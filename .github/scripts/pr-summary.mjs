/**
 * Trusted CI summary and first-PR contributor welcome automation (Phase D6).
 *
 * SECURITY GUARANTEES:
 * - Never checks out PR-head code or executes PR scripts.
 * - Never downloads or consumes PR workflow artifacts.
 * - Uses fresh GitHub API metadata from `workflow_run` and `pulls`.
 * - Never claims all checks passed unless overall conclusion is `success` and
 *   every expected job (and no unexpected job) is present, unique, completed, and successful.
 */

import { EXPECTED_CI_JOBS, MARKERS, isTrustedBotComment } from './lib/constants.mjs';
import { createGitHubClient } from './lib/github-client.mjs';
import { createCommentWithMarkerReconciliation } from './lib/retry.mjs';
import { resolvePullRequestFromWorkflowRun } from './lib/workflow-run-pr.mjs';

export const EXPECTED_JOBS = EXPECTED_CI_JOBS;

function isPermissionDeniedError(err) {
  return err?.status === 403 || /\b403\b|resource not accessible by integration/i.test(err?.message || '');
}

async function listCommentsCompat(client, prNumber) {
  if (typeof client.listIssueComments === 'function') {
    return client.listIssueComments(prNumber);
  }
  return client.listComments(prNumber);
}

export function formatConclusion(status, conclusion) {
  if (status && status !== 'completed') {
    return `⏳ ${status}`;
  }
  switch (conclusion) {
    case 'success':
      return '✅ Passed';
    case 'failure':
      return '❌ Failed';
    case 'cancelled':
      return '⚪ Cancelled';
    case 'skipped':
      return '⚪ Skipped';
    case 'timed_out':
      return '⏱️ Timed Out';
    default:
      return `⚠️ ${conclusion || 'Unknown'}`;
  }
}

/**
 * Evaluates CI jobs strictly against EXPECTED_CI_JOBS.
 *
 * @param {Array<{ name: string, status?: string, conclusion?: string }>} jobs
 * @param {string[]} expectedJobs
 * @param {string | null} [overallConclusion]
 */
export function evaluateCiJobs(
  jobs = [],
  expectedJobs = EXPECTED_CI_JOBS,
  overallConclusion = null
) {
  const safeJobs = Array.isArray(jobs) ? jobs : [];
  const expectedSet = new Set(expectedJobs);
  const counts = new Map();
  for (const job of safeJobs) {
    counts.set(job?.name, (counts.get(job?.name) || 0) + 1);
  }

  const missingJobs = [];
  const duplicateJobs = [];
  const unexpectedJobs = [];
  const failingOrIncompleteJobs = [];

  for (const expectedName of expectedJobs) {
    const count = counts.get(expectedName) || 0;
    if (count === 0) {
      missingJobs.push(expectedName);
    } else if (count > 1) {
      duplicateJobs.push(expectedName);
    }
  }

  for (const job of safeJobs) {
    if (!expectedSet.has(job?.name)) {
      unexpectedJobs.push(job?.name || 'Unknown Job');
    }
    const status = job?.status || 'completed';
    if (status !== 'completed' || job?.conclusion !== 'success') {
      failingOrIncompleteJobs.push({
        name: job?.name || 'Unknown Job',
        status,
        conclusion: job?.conclusion || 'unknown'
      });
    }
  }

  const overallOk = overallConclusion === null || overallConclusion === 'success';
  const allPassed =
    overallOk &&
    safeJobs.length === expectedJobs.length &&
    missingJobs.length === 0 &&
    duplicateJobs.length === 0 &&
    unexpectedJobs.length === 0 &&
    failingOrIncompleteJobs.length === 0;

  return {
    allPassed,
    missingJobs,
    duplicateJobs,
    unexpectedJobs,
    failingOrIncompleteJobs
  };
}

/**
 * Generates deterministic markdown comment body for a CI summary.
 */
export function generateCiSummaryComment({
  prAuthor,
  owner,
  repo,
  jobs = [],
  runUrl = '#',
  overallConclusion = 'unknown',
  errorMessage = null,
  includeWelcome = false,
  expectedJobs = EXPECTED_CI_JOBS
}) {
  const welcomeSection = includeWelcome
    ? `${MARKERS.PR_WELCOME}
> 👋 Welcome @${prAuthor || 'contributor'}! Thanks for opening a pull request on **${owner}/${repo}**.  
> Please review [CONTRIBUTING.md](https://github.com/${owner}/${repo}/blob/main/CONTRIBUTING.md) and confirm your PR references its assigned issue and completes all checklist items.\n\n`
    : '';

  if (errorMessage) {
    return `${MARKERS.PR_CI_SUMMARY}
${welcomeSection}### 🤖 Pull Request CI Summary

⚠️ **Error Retrieving CI Job Details:** ${errorMessage}

- **Workflow Run:** [Inspect GitHub Actions Run](${runUrl})
- **Status:** Check run outcome could not be verified. Do not assume checks passed.`;
  }

  const evaluation = evaluateCiJobs(jobs, expectedJobs, overallConclusion);

  const statusHeadline = evaluation.allPassed
    ? '✅ **All required CI checks passed!**'
    : '❌ **CI checks did not cleanly pass (missing, unexpected, failed, skipped, or incomplete jobs detected).**';

  const rows = jobs.map(
    (j) => `| ${j.name || 'Unknown Job'} | ${formatConclusion(j.status, j.conclusion)} |`
  );

  for (const missing of evaluation.missingJobs) {
    rows.push(`| ${missing} | ❌ Missing |`);
  }

  const issues = [];
  if (overallConclusion !== 'success') {
    issues.push(`- **Workflow conclusion:** \`${overallConclusion || 'unknown'}\``);
  }
  if (evaluation.missingJobs.length > 0) {
    issues.push(`- **Missing required jobs:** ${evaluation.missingJobs.join(', ')}`);
  }
  if (evaluation.duplicateJobs.length > 0) {
    issues.push(`- **Duplicate job entries:** ${evaluation.duplicateJobs.join(', ')}`);
  }
  if (evaluation.unexpectedJobs.length > 0) {
    issues.push(`- **Unexpected job entries:** ${evaluation.unexpectedJobs.join(', ')}`);
  }
  if (evaluation.failingOrIncompleteJobs.length > 0) {
    const details = evaluation.failingOrIncompleteJobs
      .map((j) => `${j.name} (${j.status !== 'completed' ? j.status : j.conclusion})`)
      .join(', ');
    issues.push(`- **Non-passing jobs:** ${details}`);
  }

  return `${MARKERS.PR_CI_SUMMARY}
${welcomeSection}### 🤖 Pull Request CI Summary

${statusHeadline}

| Check Job | Outcome |
|---|---|
${rows.length > 0 ? rows.join('\n') : '| _No jobs reported_ | ❌ Missing |'}

${issues.length > 0 ? `${issues.join('\n')}\n\n` : ''}- **Workflow Conclusion:** \`${overallConclusion}\`
- **Workflow Run:** [Inspect GitHub Actions Run](${runUrl})`;
}

/**
 * Handles `workflow_run: completed` safely using trusted API metadata only.
 */
export async function handleWorkflowRunCompleted({ client, event }) {
  const { action, workflow_run: run } = event || {};

  if (action !== 'completed') {
    return { handled: false, reason: `Ignored workflow_run action: ${action}` };
  }

  if (!run || !run.id) {
    throw new Error('Malformed workflow_run payload: missing workflow_run.id.');
  }

  let prNumber = null;
  let pr = null;

  if (
    run.head_sha &&
    typeof client.getPullRequest === 'function' &&
    typeof client.listPullRequests === 'function'
  ) {
    const resolution = await resolvePullRequestFromWorkflowRun({ client, run });
    if (!resolution.verified || !resolution.prNumber) {
      return {
        handled: false,
        reason: resolution.reason || 'Workflow run has no verified pull request'
      };
    }
    prNumber = resolution.prNumber;
    pr = resolution.pr;
  } else {
    const associatedPr = Array.isArray(run.pull_requests)
      ? run.pull_requests[0]
      : null;

    if (!associatedPr || !associatedPr.number) {
      return {
        handled: false,
        reason: 'Workflow run has no associated pull request'
      };
    }
    prNumber = associatedPr.number;
    pr = await client.getPullRequest(prNumber);
  }

  const runUrl =
    run.html_url ||
    `https://github.com/${client.owner}/${client.repo}/actions/runs/${run.id}`;

  let jobs = [];
  let errorMessage = null;
  try {
    jobs = await client.listWorkflowRunJobs(run.id);
    if (!Array.isArray(jobs)) {
      errorMessage = 'Malformed jobs payload received from GitHub API';
      jobs = [];
    }
  } catch (err) {
    errorMessage = err.message;
  }

  const overallConclusion = run.conclusion || 'unknown';
  const evaluation = evaluateCiJobs(jobs, EXPECTED_CI_JOBS, overallConclusion);
  const ciPassed = !errorMessage && evaluation.allPassed;

  const existingComments = await listCommentsCompat(client, prNumber);
  if (!Array.isArray(existingComments)) {
    throw new Error(`Malformed comments payload for PR #${prNumber}`);
  }

  const existingSummary = existingComments.find(
    (c) =>
      isTrustedBotComment(c) &&
      typeof c.body === 'string' &&
      c.body.includes(MARKERS.PR_CI_SUMMARY)
  );
  const alreadyWelcomed = existingComments.some(
    (c) =>
      isTrustedBotComment(c) &&
      typeof c.body === 'string' &&
      (c.body.includes(MARKERS.PR_WELCOME) || c.body.includes(MARKERS.PR_INTAKE))
  );

  const commentBody = generateCiSummaryComment({
    prAuthor: pr?.user?.login,
    owner: client.owner,
    repo: client.repo,
    jobs,
    runUrl,
    overallConclusion,
    errorMessage,
    includeWelcome: !alreadyWelcomed
  });

  try {
    if (existingSummary) {
      await client.updateComment(existingSummary.id, commentBody);
      return {
        handled: true,
        action: 'summary_updated',
        prNumber,
        commentId: existingSummary.id,
        ciPassed,
        hadError: Boolean(errorMessage),
        evaluation,
        commentBody
      };
    }

    const writeResult = await createCommentWithMarkerReconciliation({
      client,
      issueNumber: prNumber,
      body: commentBody,
      marker: MARKERS.PR_CI_SUMMARY,
      isTrustedComment: isTrustedBotComment
    });

    if (writeResult.reconciled && writeResult.comment?.id) {
      await client.updateComment(writeResult.comment.id, commentBody);
      return {
        handled: true,
        action: 'summary_updated',
        reconciled: true,
        prNumber,
        commentId: writeResult.comment.id,
        ciPassed,
        hadError: Boolean(errorMessage),
        evaluation,
        commentBody
      };
    }

    return {
      handled: true,
      action: 'summary_created',
      prNumber,
      commentId: writeResult.comment?.id,
      ciPassed,
      hadError: Boolean(errorMessage),
      evaluation,
      commentBody
    };
  } catch (commentErr) {
    if (isPermissionDeniedError(commentErr)) {
      return {
        handled: false,
        action: 'summary_comment_permission_denied',
        commentPermissionDenied: true,
        permissionError: commentErr.message,
        prNumber,
        ciPassed,
        hadError: Boolean(errorMessage),
        evaluation,
        jobs,
        commentBody
      };
    }
    throw commentErr;
  }
}

// CLI entrypoint
if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('pr-summary.mjs')) {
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
      const result = await handleWorkflowRunCompleted({ client, event });

      if (result.commentBody && process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.commentBody}\n`);
      }

      if (result.commentPermissionDenied) {
        console.warn(
          `::warning::Optional PR CI summary comment could not be posted for PR #${result.prNumber} due to insufficient write permission (HTTP 403). Application CI result: ciPassed=${result.ciPassed}.`
        );
      }

      console.log('PR summary result:', JSON.stringify({
        ...result,
        commentBody: undefined
      }));
    } catch (err) {
      console.error('Fatal error during PR summary generation:', err);
      process.exit(1);
    }
  });
}
