/**
 * Automatic PR category labeling and linked-issue label inheritance script.
 *
 * Security & Governance Guarantees:
 * - Inherits labels from the PR's primary verified linked issue (exact same resolution
 *   order as pr-policy.mjs) as a separate provenance-aware step without weakening the
 *   file-classification allowlist.
 * - Rejects conflicting WOCS difficulty labels (`level 1`, `level 2`, `level 3`) rather
 *   than silently choosing one, allowing WOCS validation to report inconsistencies.
 * - File-based classification applies ONLY allowlisted category labels (`backend`,
 *   `frontend`, `documentation`, `testing`, `github-actions`, `ci`).
 * - NEVER removes or overwrites existing/manual PR labels; deduplicates case-insensitively.
 * - Creates missing category labels idempotently (`422` race-safe with re-fetch).
 * - Excludes bot-authored PRs cleanly and re-fetches PR labels after mutation to verify final state.
 */

import { WOCS_LEVEL_LABELS } from './lib/constants.mjs';
import {
  MALFORMED_ISSUE_REF_PATTERN,
  extractAllLinkedIssueNumbers,
  stripCommentsAndCode
} from './lib/command-parser.mjs';
import { createGitHubClient } from './lib/github-client.mjs';
import {
  ALLOWED_CATEGORY_LABELS,
  CATEGORY_LABEL_DEFINITIONS,
  PROPAGATABLE_ISSUE_LABELS,
  PROTECTED_MANUAL_LABELS,
  classifyChangedFiles,
  loadLabelerConfig
} from './lib/labeler-config.mjs';
import { revalidatePullRequestChecks } from './lib/policy-dispatch.mjs';
import { resolvePullRequestFromWorkflowRun } from './lib/workflow-run-pr.mjs';

const WOCS_LEVEL_SET = new Set(WOCS_LEVEL_LABELS.map((l) => l.toLowerCase()));
const PROPAGATABLE_ISSUE_LABELS_LOWER = new Set(
  [...PROPAGATABLE_ISSUE_LABELS].map((l) => l.toLowerCase())
);

function labelNameOf(label) {
  return typeof label === 'string' ? label : (label?.name || '');
}

function isBotUser(user) {
  return !user || !user.login || user.type === 'Bot' || user.login.endsWith('[bot]');
}

function isAlreadyExistsError(err) {
  return err?.status === 422 || /\b422\b|already_exists/i.test(err?.message || '');
}

function isPermissionDeniedError(err) {
  return err?.status === 403 || /\b403\b|resource not accessible by integration/i.test(err?.message || '');
}

function isNotFoundError(err) {
  return err?.status === 404 || /\b404\b/i.test(err?.message || '');
}

function dedupeCaseInsensitive(labels) {
  const seen = new Set();
  const out = [];
  for (const lbl of labels) {
    const clean = String(lbl || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function indexRepositoryLabels(repoLabels) {
  const byLower = new Map();
  for (const lbl of repoLabels || []) {
    const name = labelNameOf(lbl);
    if (name) byLower.set(name.toLowerCase(), name);
  }
  return byLower;
}

/**
 * Resolves labels to inherit strictly from a single unambiguous verified linked issue.
 * If multiple closing issue references are present, skips linked-issue inheritance with an
 * explicit ambiguity warning while allowing file-based category labeling to continue.
 */
async function resolveLinkedIssueInheritance({ client, pr, existingLabels }) {
  const warnings = [];
  const rawBody = pr.body || '';
  const linkedIssueNumbers = extractAllLinkedIssueNumbers(rawBody);

  if (linkedIssueNumbers.length === 0) {
    let linkedIssueStatus = 'none';
    if (MALFORMED_ISSUE_REF_PATTERN.test(stripCommentsAndCode(rawBody))) {
      linkedIssueStatus = 'malformed';
      warnings.push(
        `PR #${pr.number} contains a malformed closing issue reference; skipping linked-issue label inheritance.`
      );
    }
    return {
      linkedIssueNumber: null,
      linkedIssueStatus,
      inheritedCandidates: [],
      conflictingWocsLevels: [],
      warnings
    };
  }

  if (linkedIssueNumbers.length > 1) {
    warnings.push(
      `PR #${pr.number} links multiple issues (#${linkedIssueNumbers.join(', #')}); skipping automatic linked-issue label inheritance to avoid ambiguity.`
    );
    return {
      linkedIssueNumber: null,
      linkedIssueStatus: 'ambiguous_multiple',
      inheritedCandidates: [],
      conflictingWocsLevels: [],
      warnings
    };
  }

  const primaryNum = linkedIssueNumbers[0];
  let linkedIssue = null;
  try {
    linkedIssue = await client.getIssue(primaryNum);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      throw new Error(
        `GitHub denied reading linked issue #${primaryNum} with HTTP 403. Ensure pull-request-labeler.yml declares 'issues: read' alongside 'pull-requests: write'. (${err.message})`
      );
    }
    if (isNotFoundError(err)) {
      warnings.push(
        `Linked issue #${primaryNum} could not be found; skipped issue label inheritance.`
      );
      return {
        linkedIssueNumber: primaryNum,
        linkedIssueStatus: 'not_found',
        inheritedCandidates: [],
        conflictingWocsLevels: [],
        warnings
      };
    }
    throw err;
  }

  if (!linkedIssue || linkedIssue.pull_request) {
    warnings.push(
      `Linked reference #${primaryNum} is a pull request, not a GitHub issue; skipped label inheritance.`
    );
    return {
      linkedIssueNumber: primaryNum,
      linkedIssueStatus: 'referenced_is_pr',
      inheritedCandidates: [],
      conflictingWocsLevels: [],
      warnings
    };
  }

  const issueLabels = dedupeCaseInsensitive((linkedIssue.labels || []).map(labelNameOf));
  const issueLevelLabels = issueLabels.filter((lbl) => WOCS_LEVEL_SET.has(lbl.toLowerCase()));
  const prLevelLabels = existingLabels.filter((lbl) => WOCS_LEVEL_SET.has(lbl.toLowerCase()));
  const prLevelSet = new Set(prLevelLabels.map((lbl) => lbl.toLowerCase()));

  let conflictingWocsLevels = [];
  const inheritedCandidates = [];

  if (issueLevelLabels.length > 1) {
    conflictingWocsLevels = issueLevelLabels;
    warnings.push(
      `Linked issue #${primaryNum} has contradictory WOCS difficulty labels [${issueLevelLabels.join(', ')}]. Refusing to silently select one so WOCS validation can report the conflict.`
    );
  }

  for (const lbl of issueLabels) {
    const lower = lbl.toLowerCase();
    // Enforce explicit propagation allowlist so administrative/triage labels
    // (wontfix, duplicate, invalid, good first issue, help wanted, question, etc.) never propagate
    if (!PROPAGATABLE_ISSUE_LABELS_LOWER.has(lower)) {
      continue;
    }
    if (WOCS_LEVEL_SET.has(lower)) {
      if (issueLevelLabels.length > 1) {
        continue;
      }
      if (prLevelLabels.length > 0 && !prLevelSet.has(lower)) {
        warnings.push(
          `PR #${pr.number} already carries WOCS difficulty label [${prLevelLabels.join(', ')}] while linked issue #${primaryNum} has '${lbl}'. Preserved existing PR difficulty label without overwriting.`
        );
        continue;
      }
    }
    inheritedCandidates.push(lbl);
  }

  return {
    linkedIssueNumber: linkedIssue.number || primaryNum,
    linkedIssueStatus: 'verified',
    inheritedCandidates,
    conflictingWocsLevels,
    warnings
  };
}

/**
 * Ensures allowlisted category labels exist in repository taxonomy (race-safe on HTTP 422).
 */
async function resolveCategoryLabelsInRepo({ client, prNumber, missingCategoryCandidates }) {
  const bootstrappedLabels = [];
  if (missingCategoryCandidates.length === 0) {
    return { categoryLabels: [], bootstrappedLabels };
  }

  if (typeof client.listRepositoryLabels !== 'function') {
    return { categoryLabels: [...missingCategoryCandidates], bootstrappedLabels };
  }

  const repoLabels = await client.listRepositoryLabels();
  let byLower = indexRepositoryLabels(repoLabels);

  if (typeof client.createLabel === 'function') {
    for (const lbl of missingCategoryCandidates) {
      if (byLower.has(lbl.toLowerCase())) continue;
      const def = CATEGORY_LABEL_DEFINITIONS[lbl];
      if (!def) continue;

      try {
        const created = await client.createLabel(def);
        const createdName = labelNameOf(created) || def.name;
        byLower.set(createdName.toLowerCase(), createdName);
        bootstrappedLabels.push(createdName);
      } catch (createErr) {
        if (isPermissionDeniedError(createErr)) {
          throw new Error(
            `Missing permission to create category label '${lbl}' on PR #${prNumber} (HTTP 403). Create the allowlisted labels or grant Actions read/write token permissions in repository Settings -> Actions -> General -> Workflow permissions. (${createErr.message})`
          );
        }
        if (isAlreadyExistsError(createErr)) {
          const refreshed = await client.listRepositoryLabels();
          byLower = indexRepositoryLabels(refreshed);
          if (!byLower.has(lbl.toLowerCase())) {
            throw new Error(
              `Label creation returned HTTP 422 for '${lbl}' and label could not be found on re-fetch.`
            );
          }
        } else {
          throw createErr;
        }
      }
    }
  }

  const resolved = missingCategoryCandidates
    .map((lbl) => byLower.get(lbl.toLowerCase()))
    .filter(Boolean);

  return { categoryLabels: resolved, bootstrappedLabels };
}

/**
 * Resolves PR and applies inherited linked-issue labels plus allowlisted category labels idempotently.
 */
export async function handlePullRequestLabeling({
  client,
  event = {},
  dispatchPrNumber,
  rules,
  labelerConfigPath
}) {
  let prNumber = null;

  const directOrDispatch =
    event?.pull_request?.number || dispatchPrNumber || event?.inputs?.pr_number;

  if (directOrDispatch) {
    const parsed = parseInt(String(directOrDispatch), 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`Invalid pull request number: ${directOrDispatch}`);
    }
    prNumber = parsed;
  } else if (event?.workflow_run) {
    const resolution = await resolvePullRequestFromWorkflowRun({
      client,
      run: event.workflow_run
    });
    if (!resolution.verified || !resolution.prNumber) {
      return {
        handled: false,
        action: 'skipped_unresolved_workflow_run',
        reason: resolution.reason || 'Could not resolve PR for workflow_run',
        warnings: []
      };
    }
    prNumber = resolution.prNumber;
  }

  if (!prNumber) {
    return {
      handled: false,
      action: 'skipped_missing_pr',
      reason: 'No pull request number found in event payload or dispatch inputs',
      warnings: []
    };
  }

  const pr = await client.getPullRequest(prNumber);
  if (isBotUser(pr.user)) {
    return {
      handled: false,
      action: 'skipped_bot_author',
      prNumber,
      reason: 'Bot pull requests are excluded from contributor category labeler',
      warnings: []
    };
  }

  if (pr.state && pr.state !== 'open') {
    return {
      handled: false,
      action: 'skipped_closed_pr',
      prNumber,
      reason: `PR #${prNumber} is ${pr.state}`,
      warnings: []
    };
  }

  if (pr.base?.ref && pr.base.ref !== 'main') {
    return {
      handled: false,
      action: 'skipped_non_main_base',
      prNumber,
      reason: `PR #${prNumber} targets '${pr.base.ref}' rather than 'main'`,
      warnings: []
    };
  }

  const existingLabels = dedupeCaseInsensitive((pr.labels || []).map(labelNameOf));
  const existingSet = new Set(existingLabels.map((l) => l.toLowerCase()));

  // 1. Provenance-aware linked issue label inheritance (independent from path allowlist)
  const {
    linkedIssueNumber,
    linkedIssueStatus,
    inheritedCandidates,
    conflictingWocsLevels,
    warnings
  } = await resolveLinkedIssueInheritance({ client, pr, existingLabels });

  const missingInheritedLabels = inheritedCandidates.filter(
    (lbl) => !existingSet.has(lbl.toLowerCase())
  );
  const inheritedLowerSet = new Set(inheritedCandidates.map((l) => l.toLowerCase()));

  // 2. File-based category classification (strictly restricted to allowlisted category labels)
  const activeRules = rules || loadLabelerConfig(labelerConfigPath);
  const changedFiles = await client.listPullRequestFiles(prNumber);
  const matchedCategories = classifyChangedFiles(changedFiles, activeRules).filter(
    (lbl) => ALLOWED_CATEGORY_LABELS.has(lbl) && !PROTECTED_MANUAL_LABELS.has(lbl)
  );

  const missingCategoryCandidates = matchedCategories.filter(
    (lbl) => !existingSet.has(lbl.toLowerCase()) && !inheritedLowerSet.has(lbl.toLowerCase())
  );

  const { categoryLabels, bootstrappedLabels } = await resolveCategoryLabelsInRepo({
    client,
    prNumber,
    missingCategoryCandidates
  });

  const labelsToApply = dedupeCaseInsensitive([
    ...missingInheritedLabels,
    ...categoryLabels
  ]).filter((lbl) => !existingSet.has(lbl.toLowerCase()));

  if (labelsToApply.length === 0) {
    return {
      handled: true,
      action: 'no_new_labels_needed',
      prNumber,
      linkedIssueNumber,
      linkedIssueStatus,
      inheritedLabels: [],
      conflictingWocsLevels,
      matchedCategories,
      appliedLabels: [],
      bootstrappedLabels,
      finalLabels: existingLabels,
      warnings
    };
  }

  try {
    await client.addLabels(prNumber, labelsToApply);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      throw new Error(
        `GitHub denied adding labels [${labelsToApply.join(', ')}] to PR #${prNumber} with HTTP 403. Ensure pull-request-labeler.yml runs with 'pull-requests: write' in trusted default-branch context and verify Settings -> Actions -> General -> Workflow permissions. (${err.message})`
      );
    }
    throw err;
  }

  // Re-fetch PR to verify final labels include both newly added and pre-existing labels
  const updatedPr = await client.getPullRequest(prNumber);
  const finalLabels = dedupeCaseInsensitive((updatedPr.labels || []).map(labelNameOf));
  const finalLowerSet = new Set(finalLabels.map((l) => l.toLowerCase()));
  const unverifiedAdded = labelsToApply.filter((l) => !finalLowerSet.has(l.toLowerCase()));
  const missingExisting = existingLabels.filter((l) => !finalLowerSet.has(l.toLowerCase()));

  if (unverifiedAdded.length > 0 || missingExisting.length > 0) {
    throw new Error(
      `Label verification failed on PR #${prNumber}: missing added=[${unverifiedAdded.join(', ')}], missing preserved=[${missingExisting.join(', ')}].`
    );
  }

  // Because GITHUB_TOKEN label mutations do not re-trigger `pull_request` workflows,
  // explicitly revalidate policy & WOCS label checks ONLY when labels actually changed.
  let revalidation = null;
  if (typeof client.dispatchWorkflow === 'function') {
    revalidation = await revalidatePullRequestChecks({
      client,
      prNumber,
      ref: pr.base?.ref || 'main',
      includeLabelCheck: true
    });
    if (revalidation.warnings?.length > 0) {
      warnings.push(...revalidation.warnings);
    }
  }

  const appliedLower = new Set(labelsToApply.map((l) => l.toLowerCase()));
  const appliedInherited = missingInheritedLabels.filter((l) =>
    appliedLower.has(l.toLowerCase())
  );

  return {
    handled: true,
    action: 'labels_applied',
    prNumber,
    linkedIssueNumber,
    linkedIssueStatus,
    inheritedLabels: appliedInherited,
    conflictingWocsLevels,
    matchedCategories,
    appliedLabels: labelsToApply,
    bootstrappedLabels,
    finalLabels,
    revalidation,
    warnings
  };
}

// CLI entrypoint
if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('pr-labeler.mjs')) {
  import('node:fs').then(async (fs) => {
    try {
      const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
      const token = process.env.GITHUB_TOKEN;
      const repo = process.env.GITHUB_REPOSITORY;

      if (!token || !repo) {
        console.error('Missing GITHUB_TOKEN or GITHUB_REPOSITORY.');
        process.exit(1);
      }

      const client = createGitHubClient(token, repo);
      const result = await handlePullRequestLabeling({
        client,
        event,
        dispatchPrNumber: process.env.DISPATCH_PR_NUMBER
      });
      for (const warn of result.warnings || []) {
        console.warn(`::warning::${warn}`);
      }
      console.log('PR labeler result:', JSON.stringify(result));
    } catch (err) {
      console.error('Fatal error during PR labeling:', err?.message || err);
      process.exit(1);
    }
  });
}
