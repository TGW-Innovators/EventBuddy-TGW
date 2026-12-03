/**
 * Pull request intake, author assignment, and maintainer review-request automation.
 * Runs in trusted default-branch context (`workflow_run` / `workflow_dispatch`).
 *
 * Responsibilities (executed independently so one failure never blocks others):
 * 1. Post one idempotent contributor onboarding welcome comment without claiming CI passed.
 * 2. Automatically assign the PR author while preserving existing PR assignees.
 * 3. Request review from configured repository maintainer (`vars.PR_REVIEWER`),
 *    deferring draft PRs until ready for review and never requesting self-review.
 */

import { MARKERS, isTrustedBotComment } from './lib/constants.mjs';
import { parseUsernameArg } from './lib/command-parser.mjs';
import { createGitHubClient } from './lib/github-client.mjs';
import { welcomePullRequestComment } from './lib/response-templates.mjs';
import { createCommentWithMarkerReconciliation } from './lib/retry.mjs';
import { resolvePullRequestFromWorkflowRun } from './lib/workflow-run-pr.mjs';

const SUPPORTED_DIRECT_PR_ACTIONS = new Set([
  'opened',
  'reopened',
  'ready_for_review'
]);

function isPermissionDeniedError(err) {
  return (
    err?.status === 403 ||
    /\b403\b|resource not accessible by integration/i.test(err?.message || '')
  );
}

function isBotUser(user) {
  return (
    !user ||
    !user.login ||
    user.type === 'Bot' ||
    user.login.endsWith('[bot]')
  );
}

function extractLogins(users) {
  if (!Array.isArray(users)) return [];
  const seen = new Set();
  const logins = [];
  for (const user of users) {
    const login = typeof user === 'string' ? user : user?.login;
    if (!login) continue;
    const key = login.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    logins.push(login);
  }
  return logins;
}

/**
 * Normalizes a GitHub reviewer login configured via `vars.PR_REVIEWER`.
 * Never falls back to organization names or hardcoded accounts.
 */
export function normalizeReviewerLogin(rawReviewer) {
  if (!rawReviewer || typeof rawReviewer !== 'string') {
    return { configured: false, valid: false, login: null };
  }
  const stripped = rawReviewer.trim().replace(/^@/, '');
  if (!stripped) {
    return { configured: false, valid: false, login: null };
  }
  const validated = parseUsernameArg(stripped);
  if (!validated) {
    return { configured: true, valid: false, login: null, raw: rawReviewer };
  }
  return { configured: true, valid: true, login: validated };
}

/**
 * Evaluates whether the configured reviewer holds an active, non-invalidated
 * APPROVED review on the exact current PR head SHA.
 */
export function hasCurrentHeadApproval(reviews, reviewerLogin, currentHeadSha) {
  if (!currentHeadSha || !reviewerLogin || !Array.isArray(reviews)) {
    return false;
  }

  const targetLower = reviewerLogin.toLowerCase();
  const sameHeadReviews = reviews
    .filter(
      (rev) =>
        rev?.user?.login?.toLowerCase() === targetLower &&
        rev?.commit_id === currentHeadSha
    )
    .map((rev, idx) => ({
      rev,
      idx,
      ts: rev?.submitted_at ? Date.parse(rev.submitted_at) : Number.NaN
    }))
    .sort((a, b) => {
      if (!Number.isNaN(a.ts) && !Number.isNaN(b.ts) && a.ts !== b.ts) {
        return a.ts - b.ts;
      }
      return a.idx - b.idx;
    });

  let approved = false;
  for (const { rev } of sameHeadReviews) {
    const state = String(rev?.state || '').toUpperCase();
    if (state === 'APPROVED') {
      approved = true;
    } else if (state === 'CHANGES_REQUESTED' || state === 'DISMISSED') {
      approved = false;
    }
  }
  return approved;
}

/**
 * Posts one idempotent PR onboarding welcome comment without throwing into sibling steps.
 */
async function ensureWelcomeCommentPosted({ client, pr }) {
  try {
    const existingComments =
      typeof client.listIssueComments === 'function'
        ? await client.listIssueComments(pr.number)
        : await client.listComments(pr.number);

    if (!Array.isArray(existingComments)) {
      throw new Error(`Malformed comments payload checking PR #${pr.number}`);
    }

    const alreadyWelcomed = existingComments.some(
      (c) =>
        isTrustedBotComment(c) &&
        typeof c.body === 'string' &&
        (c.body.includes(MARKERS.PR_INTAKE) || c.body.includes(MARKERS.PR_WELCOME))
    );

    if (alreadyWelcomed) {
      return {
        ok: true,
        failed: false,
        mutated: false,
        status: 'already_welcomed',
        commentId: null
      };
    }

    const body = welcomePullRequestComment(
      pr.user.login,
      pr.number,
      client.owner,
      client.repo
    );

    try {
      const writeResult = await createCommentWithMarkerReconciliation({
        client,
        issueNumber: pr.number,
        body,
        marker: MARKERS.PR_INTAKE,
        isTrustedComment: isTrustedBotComment
      });

      return {
        ok: true,
        failed: false,
        mutated: true,
        ...(writeResult.reconciled ? { reconciled: true } : {}),
        status: 'pr_intake_welcome_posted',
        commentId: writeResult.comment?.id || null
      };
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        return {
          ok: false,
          failed: true,
          mutated: false,
          status: 'failed',
          commentId: null,
          error: `GitHub rejected PR intake comment on PR #${pr.number} with HTTP 403. Ensure pull-request-intake.yml runs in trusted default-branch context with 'pull-requests: write' and repository Actions workflow permissions allow read/write tokens (Settings -> Actions -> General -> Workflow permissions). (${err.message})`
        };
      }

      return {
        ok: false,
        failed: true,
        mutated: false,
        status: 'failed',
        commentId: null,
        error: `Failed to post PR welcome comment on PR #${pr.number}: ${err?.message || err}`
      };
    }
  } catch (err) {
    return {
      ok: false,
      failed: true,
      mutated: false,
      status: 'failed',
      commentId: null,
      error: `Failed to inspect/post PR welcome comment on PR #${pr.number}: ${err?.message || err}`
    };
  }
}

/**
 * Ensures the PR author is assigned to the PR while preserving existing assignees
 * and verifying final state from GitHub API metadata. Never throws into sibling steps.
 */
export async function ensurePullRequestAuthorAssigned({ client, pr }) {
  const authorLogin = pr.user?.login;
  const existingAssignees = extractLogins(pr.assignees);
  const existingLower = new Set(existingAssignees.map((l) => l.toLowerCase()));

  if (existingLower.has(authorLogin.toLowerCase())) {
    return {
      ok: true,
      failed: false,
      mutated: false,
      status: 'already_assigned',
      finalAssignees: existingAssignees
    };
  }

  try {
    await client.addAssignees(pr.number, [authorLogin]);

    const verifiedPr = await client.getPullRequest(pr.number);
    const finalAssignees = extractLogins(verifiedPr?.assignees);
    const finalLower = new Set(finalAssignees.map((l) => l.toLowerCase()));

    if (!finalLower.has(authorLogin.toLowerCase())) {
      return {
        ok: false,
        failed: true,
        mutated: false,
        status: 'failed',
        finalAssignees,
        error: `PR assignee verification failed on PR #${pr.number}: author @${authorLogin} was absent after assignment.`
      };
    }

    const dropped = existingAssignees.filter((l) => !finalLower.has(l.toLowerCase()));
    if (dropped.length > 0) {
      return {
        ok: false,
        failed: true,
        mutated: false,
        status: 'failed',
        finalAssignees,
        error: `PR assignee verification failed on PR #${pr.number}: existing assignees [${dropped.join(', ')}] were not preserved.`
      };
    }

    return {
      ok: true,
      failed: false,
      mutated: true,
      status: 'assigned_author',
      finalAssignees
    };
  } catch (err) {
    const message = isPermissionDeniedError(err)
      ? `GitHub denied assigning PR author @${authorLogin} on PR #${pr.number} with HTTP 403. Ensure pull-request-intake.yml runs in trusted default-branch context with 'pull-requests: write' and verify Settings -> Actions -> General -> Workflow permissions. (${err.message})`
      : `Failed to assign PR author @${authorLogin} on PR #${pr.number}: ${err?.message || err}`;

    return {
      ok: false,
      failed: true,
      mutated: false,
      status: 'failed',
      finalAssignees: existingAssignees,
      error: message
    };
  }
}

/**
 * Requests a review from the configured repository maintainer unless the PR is
 * a draft, the maintainer is the PR author, or review was already requested/submitted.
 * Verifies final state from GitHub API metadata and never throws into sibling steps.
 */
export async function ensureMaintainerReviewRequested({
  client,
  pr,
  reviewerLogin
}) {
  const warnings = [];
  const parsedReviewer = normalizeReviewerLogin(reviewerLogin);
  const existingReviewers = extractLogins(pr.requested_reviewers);

  if (!parsedReviewer.configured) {
    warnings.push(
      `Repository variable 'PR_REVIEWER' is not configured. Skipping automatic maintainer review request for PR #${pr.number}; add vars.PR_REVIEWER in repository Settings -> Secrets and variables -> Actions -> Variables.`
    );
    return {
      ok: true,
      failed: false,
      mutated: false,
      requested: false,
      status: 'missing_reviewer_config',
      finalRequestedReviewers: existingReviewers,
      warnings
    };
  }

  if (!parsedReviewer.valid || !parsedReviewer.login) {
    warnings.push(
      `Configured PR_REVIEWER '${reviewerLogin}' is not a valid GitHub username. Skipping automatic maintainer review request for PR #${pr.number}.`
    );
    return {
      ok: true,
      failed: false,
      mutated: false,
      requested: false,
      status: 'invalid_reviewer_config',
      finalRequestedReviewers: existingReviewers,
      warnings
    };
  }

  const targetReviewer = parsedReviewer.login;
  const existingLower = new Set(existingReviewers.map((l) => l.toLowerCase()));

  if (pr.draft) {
    return {
      ok: true,
      failed: false,
      mutated: false,
      requested: false,
      status: 'deferred_draft',
      reviewer: targetReviewer,
      finalRequestedReviewers: existingReviewers,
      warnings
    };
  }

  if (pr.user?.login && targetReviewer.toLowerCase() === pr.user.login.toLowerCase()) {
    return {
      ok: true,
      failed: false,
      mutated: false,
      requested: false,
      status: 'skipped_self_review',
      reviewer: targetReviewer,
      finalRequestedReviewers: existingReviewers,
      warnings
    };
  }

  if (existingLower.has(targetReviewer.toLowerCase())) {
    return {
      ok: true,
      failed: false,
      mutated: false,
      requested: true,
      status: 'already_requested',
      reviewer: targetReviewer,
      finalRequestedReviewers: existingReviewers,
      warnings
    };
  }

  try {
    if (typeof client.listPullRequestReviews === 'function') {
      const currentHeadSha = pr.head?.sha || null;
      const existingReviews = await client.listPullRequestReviews(pr.number);

      if (hasCurrentHeadApproval(existingReviews, targetReviewer, currentHeadSha)) {
        return {
          ok: true,
          failed: false,
          mutated: false,
          requested: false,
          status: 'already_approved_current_head',
          reviewer: targetReviewer,
          finalRequestedReviewers: existingReviewers,
          warnings
        };
      }
    }

    await client.requestReviewers(pr.number, [targetReviewer]);

    const verifiedPr = await client.getPullRequest(pr.number);
    const finalRequestedReviewers = extractLogins(verifiedPr?.requested_reviewers);
    const finalLower = new Set(finalRequestedReviewers.map((l) => l.toLowerCase()));

    if (!finalLower.has(targetReviewer.toLowerCase())) {
      return {
        ok: false,
        failed: true,
        mutated: false,
        requested: false,
        status: 'failed',
        reviewer: targetReviewer,
        finalRequestedReviewers,
        warnings,
        error: `PR reviewer verification failed on PR #${pr.number}: @${targetReviewer} was absent from requested_reviewers after mutation.`
      };
    }

    const dropped = existingReviewers.filter((l) => !finalLower.has(l.toLowerCase()));
    if (dropped.length > 0) {
      return {
        ok: false,
        failed: true,
        mutated: false,
        requested: false,
        status: 'failed',
        reviewer: targetReviewer,
        finalRequestedReviewers,
        warnings,
        error: `PR reviewer verification failed on PR #${pr.number}: existing requested reviewers [${dropped.join(', ')}] were not preserved.`
      };
    }

    return {
      ok: true,
      failed: false,
      mutated: true,
      requested: true,
      status: 'reviewer_requested',
      reviewer: targetReviewer,
      finalRequestedReviewers,
      warnings
    };
  } catch (err) {
    const message = isPermissionDeniedError(err)
      ? `GitHub denied requesting review from @${targetReviewer} on PR #${pr.number} with HTTP 403. Ensure pull-request-intake.yml runs in trusted default-branch context with 'pull-requests: write' and verify Settings -> Actions -> General -> Workflow permissions. (${err.message})`
      : `Failed to request review from @${targetReviewer} on PR #${pr.number}: ${err?.message || err}`;

    return {
      ok: false,
      failed: true,
      mutated: false,
      requested: false,
      status: 'failed',
      reviewer: targetReviewer,
      finalRequestedReviewers: existingReviewers,
      warnings,
      error: message
    };
  }
}

/**
 * Handles pull request onboarding intake, author assignment, and review request
 * across `workflow_run`, `workflow_dispatch`, or direct `pull_request` payloads.
 */
export async function handlePullRequestIntake({
  client,
  event = {},
  dispatchPrNumber,
  reviewerLogin
}) {
  let pr = event?.pull_request || null;

  const dispatchNum = dispatchPrNumber || event?.inputs?.pr_number;
  if (!pr && dispatchNum) {
    const parsedNum = parseInt(String(dispatchNum), 10);
    if (!Number.isInteger(parsedNum) || parsedNum <= 0) {
      return {
        ok: true,
        handled: false,
        action: 'skipped_invalid_dispatch',
        reason: `Invalid dispatch PR number: ${dispatchNum}`,
        warnings: [],
        errors: []
      };
    }
    pr = await client.getPullRequest(parsedNum);
  }

  if (!pr && event?.workflow_run) {
    const resolution = await resolvePullRequestFromWorkflowRun({
      client,
      run: event.workflow_run
    });
    if (!resolution.verified || !resolution.prNumber) {
      return {
        ok: true,
        handled: false,
        action: 'skipped_unresolved_workflow_run',
        reason: resolution.reason || 'Could not verify associated PR for workflow_run',
        warnings: [],
        errors: []
      };
    }
    pr = resolution.pr?.user ? resolution.pr : await client.getPullRequest(resolution.prNumber);
  }

  if (!pr || !pr.number) {
    return {
      ok: true,
      handled: false,
      action: 'skipped_missing_pr',
      reason: 'No pull request found in event payload',
      warnings: [],
      errors: []
    };
  }

  if (event.action && !event.workflow_run && !SUPPORTED_DIRECT_PR_ACTIONS.has(event.action)) {
    return {
      ok: true,
      handled: false,
      action: 'skipped_unsupported_action',
      reason: `Ignored pull request action: ${event.action}`,
      warnings: [],
      errors: []
    };
  }

  if (pr.state && pr.state !== 'open') {
    return {
      ok: true,
      handled: false,
      action: 'skipped_closed_pr',
      reason: `PR #${pr.number} is not open (${pr.state})`,
      warnings: [],
      errors: []
    };
  }

  if (isBotUser(pr.user)) {
    return {
      ok: true,
      handled: false,
      action: 'skipped_bot_author',
      reason: 'Ignored bot-authored pull request',
      warnings: [],
      errors: []
    };
  }

  if (pr.base?.ref && pr.base.ref !== 'main') {
    return {
      ok: true,
      handled: false,
      action: 'skipped_non_main_base',
      prNumber: pr.number,
      reason: `PR #${pr.number} targets '${pr.base.ref}' rather than 'main'`,
      warnings: [],
      errors: []
    };
  }

  // Ensure fresh PR metadata (assignees, requested_reviewers, draft, head.sha) when incomplete
  if (
    typeof client.getPullRequest === 'function' &&
    (!Array.isArray(pr.assignees) || !Array.isArray(pr.requested_reviewers) || !pr.head?.sha)
  ) {
    pr = await client.getPullRequest(pr.number);
  }

  // Execute all three operations independently so a failure in one never prevents the others
  const welcome = await ensureWelcomeCommentPosted({ client, pr });
  const authorAssignment = await ensurePullRequestAuthorAssigned({ client, pr });
  const reviewRequest = await ensureMaintainerReviewRequested({
    client,
    pr,
    reviewerLogin
  });

  const warnings = [...(reviewRequest.warnings || [])];
  const errors = [
    welcome.error,
    authorAssignment.error,
    reviewRequest.error
  ].filter(Boolean);

  const anyMutation =
    welcome.mutated || authorAssignment.mutated || reviewRequest.mutated;

  let action;
  if (errors.length > 0) {
    action = anyMutation ? 'pr_intake_partial_failure' : 'pr_intake_failed';
  } else if (welcome.mutated) {
    action = 'pr_intake_welcome_posted';
  } else if (anyMutation) {
    action = 'pr_management_updated';
  } else {
    action = 'already_welcomed';
  }

  return {
    ok: errors.length === 0,
    handled: anyMutation,
    action,
    prNumber: pr.number,
    commentId: welcome.commentId,
    ...(welcome.reconciled ? { reconciled: true } : {}),
    welcome,
    authorAssignment,
    reviewRequest,
    warnings,
    errors,
    ...(errors.length === 0 && !anyMutation
      ? { reason: 'PR welcome comment, assignee, and reviewer state already up to date' }
      : {})
  };
}

// CLI entrypoint
if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('pr-intake.mjs')) {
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
      const result = await handlePullRequestIntake({
        client,
        event,
        dispatchPrNumber: process.env.DISPATCH_PR_NUMBER,
        reviewerLogin: process.env.PR_REVIEWER_LOGIN
      });
      for (const warn of result.warnings || []) {
        console.warn(`::warning::${warn}`);
      }
      for (const errMsg of result.errors || []) {
        console.error(`::error::${errMsg}`);
      }
      console.log('PR intake result:', JSON.stringify(result));
      if (result.ok === false) {
        process.exit(1);
      }
    } catch (err) {
      console.error('Fatal error during PR intake:', err?.message || err);
      process.exit(1);
    }
  });
}
