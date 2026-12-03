/**
 * Pull Request policy validator (Phase D4).
 * Read-only validation: verifies target branch, real linked issue (never a PR),
 * contributor assignment policy, required PR sections, draft handling, and WOCS labels.
 * Never closes PRs; returns actionable diagnostics on policy violations.
 */

import {
  PR_REQUIRED_SECTION_GROUPS,
  WOCS_LEVEL_LABELS,
  WOCS_PROGRAM_LABEL
} from './lib/constants.mjs';
import {
  extractAllLinkedIssueNumbers,
  stripCommentsAndCode
} from './lib/command-parser.mjs';
import { createGitHubClient } from './lib/github-client.mjs';

/**
 * Extracts non-empty body text beneath matching level-2 markdown headings.
 *
 * @param {string} body
 * @param {string[]} headings - Lowercase heading prefixes, e.g. ['## description']
 * @returns {string}
 */
export function extractSectionContent(body, headings) {
  const sanitized = stripCommentsAndCode(body);
  if (!sanitized) return '';

  const lines = sanitized.split(/\r?\n/);
  let capturing = false;
  const collected = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const lower = trimmed.toLowerCase();

    if (/^#{1,2}\s+/.test(trimmed)) {
      if (headings.some((h) => lower === h || lower.startsWith(`${h} `))) {
        capturing = true;
        continue;
      }
      if (capturing) {
        break;
      }
    } else if (capturing) {
      collected.push(trimmed);
    }
  }

  return collected.join('\n').trim();
}

/**
 * Evaluates a pull request against EventBuddy contribution and WOCS rules.
 *
 * @param {object} params
 * @param {ReturnType<typeof createGitHubClient>} params.client
 * @param {number} params.prNumber
 * @returns {Promise<{ ok: boolean, isDraft: boolean, isWocs: boolean, isDependabot?: boolean, errors: string[], warnings: string[] }>}
 */
export async function validatePullRequestPolicy({ client, prNumber }) {
  const pr = await client.getPullRequest(prNumber);
  const errors = [];
  const warnings = [];

  // 1. Target branch check
  if (pr.base?.ref !== 'main') {
    errors.push(
      `Pull request targets '${pr.base?.ref || 'unknown'}', but contributor PRs must target 'main'.`
    );
  }

  const prLabels = Array.isArray(pr.labels)
    ? pr.labels.map((l) => (typeof l === 'string' ? l : l.name))
    : [];
  const prLevelLabels = WOCS_LEVEL_LABELS.filter((l) => prLabels.includes(l));

  // Conflicting WOCS difficulty labels are always rejected, even on draft or automated PRs
  if (prLevelLabels.length > 1) {
    errors.push(
      `Conflicting WOCS level labels found on PR #${prNumber}: [${prLevelLabels.join(', ')}]. Exactly one of 'level 1', 'level 2', or 'level 3' is allowed.`
    );
  }

  // Narrowly scoped exemption strictly for GitHub Dependabot (`dependabot[bot]`)
  // Still requires targeting `main`; explicitly rejects WOCS/difficulty labels while exempting contributor issue, assignment, and template checks.
  const isDependabot = pr.user?.login === 'dependabot[bot]';
  if (isDependabot) {
    const disallowedWocsLabels = prLabels.filter(
      (l) => l === WOCS_PROGRAM_LABEL || WOCS_LEVEL_LABELS.includes(l)
    );
    if (disallowedWocsLabels.length > 0) {
      errors.push(
        `Dependabot PR #${prNumber} must not carry WOCS or difficulty labels (${disallowedWocsLabels.join(', ')}).`
      );
    }
    return {
      ok: errors.length === 0,
      isDraft: Boolean(pr.draft),
      isWocs: disallowedWocsLabels.length > 0,
      isDependabot: true,
      errors,
      warnings
    };
  }

  // 2. Linked issue lookup
  const linkedIssueNumbers = extractAllLinkedIssueNumbers(pr.body);
  let linkedIssue = null;
  let issueLabels = [];

  if (linkedIssueNumbers.length > 0) {
    const primaryNum = linkedIssueNumbers[0];
    try {
      linkedIssue = await client.getIssue(primaryNum);
      if (linkedIssue?.pull_request) {
        errors.push(
          `Linked reference #${primaryNum} is a pull request, not a GitHub issue. Link the actual issue (e.g., 'Closes #<issue>').`
        );
        linkedIssue = null;
      } else if (linkedIssue) {
        issueLabels = Array.isArray(linkedIssue.labels)
          ? linkedIssue.labels.map((l) => (typeof l === 'string' ? l : l.name))
          : [];
      }
    } catch (err) {
      errors.push(
        `Linked issue #${primaryNum} could not be fetched (${err.message}). Verify the issue number exists in this repository.`
      );
    }
  } else if (pr.draft) {
    warnings.push(
      'Draft PR does not yet reference a linked issue (e.g., `Closes #123`). Add this before marking the PR ready for review.'
    );
  } else {
    errors.push(
      'Pull request must reference a valid linked issue using GitHub closing keywords (e.g., `Closes #123`, `Fixes #123`, or `Resolves #123`).'
    );
  }

  const issueLevelLabels = WOCS_LEVEL_LABELS.filter((l) =>
    issueLabels.some((lbl) => lbl.toLowerCase() === l)
  );
  if (linkedIssue && issueLevelLabels.length > 1) {
    errors.push(
      `Conflicting WOCS level labels found on linked issue #${linkedIssue.number}: [${issueLevelLabels.join(', ')}]. Exactly one of 'level 1', 'level 2', or 'level 3' is allowed.`
    );
  }
  const isWocs =
    prLabels.includes(WOCS_PROGRAM_LABEL) ||
    prLevelLabels.length > 0 ||
    issueLabels.some((lbl) => lbl.toLowerCase() === WOCS_PROGRAM_LABEL) ||
    issueLevelLabels.length > 0;

  // Draft PRs receive preliminary checks only; full review gates apply once ready for review
  if (pr.draft) {
    if (isWocs && (!prLabels.includes(WOCS_PROGRAM_LABEL) || prLevelLabels.length === 0)) {
      warnings.push(
        'Draft WOCS PR is awaiting final WOCS labels (`wocs` and one of `level 1`, `level 2`, `level 3`) once marked ready for review.'
      );
    }
    return {
      ok: errors.length === 0,
      isDraft: true,
      isWocs,
      errors,
      warnings
    };
  }

  // 3. Ready-for-review issue state & assignment checks
  if (linkedIssue) {
    if (linkedIssue.state !== 'open') {
      errors.push(
        `Linked issue #${linkedIssue.number} is '${linkedIssue.state}'. Please reference an open issue.`
      );
    }

    const prAuthor = pr.user?.login?.toLowerCase();
    const assignees = Array.isArray(linkedIssue.assignees)
      ? linkedIssue.assignees.map((a) => a.login.toLowerCase())
      : [];

    if (!prAuthor || !assignees.includes(prAuthor)) {
      errors.push(
        `PR author @${pr.user?.login || 'unknown'} is not assigned to linked issue #${linkedIssue.number}. Per CONTRIBUTING.md, comment '/claim' on the issue to assign yourself automatically (or request manual assignment via '/assign') before opening a ready PR.`
      );
    }
  }

  // 4. Required PR template section completion checks
  for (const group of PR_REQUIRED_SECTION_GROUPS) {
    const content = extractSectionContent(pr.body, group.headings);
    if (!content || content.length < 3) {
      errors.push(
        `Required PR template section '${group.label}' is missing or empty. Complete all required sections in '.github/PULL_REQUEST_TEMPLATE.md'.`
      );
    }
  }

  // 5. WOCS label enforcement (only when PR or linked issue belongs to WOCS)
  if (isWocs) {
    if (!prLabels.includes(WOCS_PROGRAM_LABEL)) {
      errors.push(
        `WOCS PR #${prNumber} is missing the required '${WOCS_PROGRAM_LABEL}' label. An authorized maintainer/mentor must apply '/level <1|2|3>'.`
      );
    }
    if (prLevelLabels.length === 0) {
      errors.push(
        `WOCS PR #${prNumber} is missing a WOCS difficulty label ('level 1', 'level 2', or 'level 3'). An authorized maintainer/mentor must assign it via '/level <1|2|3>'.`
      );
    }
  }

  return {
    ok: errors.length === 0,
    isDraft: false,
    isWocs,
    errors,
    warnings
  };
}

// CLI entrypoint
if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('pr-policy.mjs')) {
  import('node:fs').then(async (fs) => {
    try {
      const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
      const token = process.env.GITHUB_TOKEN;
      const repo = process.env.GITHUB_REPOSITORY;
      const rawPrNumber =
        event.pull_request?.number ??
        process.env.DISPATCH_PR_NUMBER ??
        event.inputs?.pr_number;
      const prNumber = Number(rawPrNumber);

      if (!token || !repo || !Number.isInteger(prNumber) || prNumber <= 0) {
        console.error('Missing GITHUB_TOKEN, GITHUB_REPOSITORY, or valid pull_request.number.');
        process.exit(1);
      }

      const client = createGitHubClient(token, repo);
      const result = await validatePullRequestPolicy({ client, prNumber });

      for (const warn of result.warnings) {
        console.log(`::warning::${warn}`);
      }
      for (const err of result.errors) {
        console.error(`::error::${err}`);
      }

      console.log('PR Policy result:', JSON.stringify(result));
      if (!result.ok) {
        process.exit(1);
      }
    } catch (err) {
      console.error('Fatal error during PR policy check:', err);
      process.exit(1);
    }
  });
}
