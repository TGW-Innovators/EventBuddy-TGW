/**
 * Issue intake automation script (Phase D1).
 * Posts one helpful onboarding comment when a human opens a new issue,
 * using trusted bot authorship checks and marker-reconciled idempotency.
 */

import { MARKERS, isTrustedBotComment } from './lib/constants.mjs';
import { welcomeIssueComment } from './lib/response-templates.mjs';
import { createGitHubClient } from './lib/github-client.mjs';
import { createCommentWithMarkerReconciliation } from './lib/retry.mjs';

/**
 * Handles newly opened issue events.
 *
 * @param {object} params
 * @param {ReturnType<typeof createGitHubClient>} params.client
 * @param {object} params.event
 * @returns {Promise<{ handled: boolean, action?: string, reconciled?: boolean, reason?: string }>}
 */
export async function handleIssueOpened({ client, event }) {
  const { action, issue } = event || {};

  if (action !== 'opened') {
    return { handled: false, reason: `Ignored action: ${action}` };
  }

  if (!issue || !issue.number) {
    throw new Error('Malformed issue event payload: missing issue number.');
  }

  // Never process pull requests via issue intake
  if (issue.pull_request) {
    return { handled: false, reason: 'Ignored pull request payload' };
  }

  // Ignore bot-created issues
  const author = issue.user;
  if (!author || !author.login || author.type === 'Bot' || author.login.endsWith('[bot]')) {
    return { handled: false, reason: 'Ignored bot or anonymous issue author' };
  }

  // Re-fetch current paginated comments; fail clearly on API error rather than posting duplicates
  const existingComments =
    typeof client.listIssueComments === 'function'
      ? await client.listIssueComments(issue.number)
      : await client.listComments(issue.number);

  if (!Array.isArray(existingComments)) {
    throw new Error(`Failed to check existing comments on issue #${issue.number}: malformed comments payload`);
  }

  const alreadyWelcomed = existingComments.some(
    (c) =>
      isTrustedBotComment(c) &&
      typeof c.body === 'string' &&
      c.body.includes(MARKERS.ISSUE_INTAKE)
  );

  if (alreadyWelcomed) {
    return { handled: false, reason: 'Welcome comment already posted' };
  }

  const body = welcomeIssueComment(author.login, client.owner, client.repo);
  const writeResult = await createCommentWithMarkerReconciliation({
    client,
    issueNumber: issue.number,
    body,
    marker: MARKERS.ISSUE_INTAKE,
    isTrustedComment: isTrustedBotComment
  });

  if (writeResult.reconciled) {
    return { handled: true, action: 'welcome_posted', reconciled: true };
  }

  return { handled: true, action: 'welcome_posted' };
}

// CLI entrypoint
if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('issue-intake.mjs')) {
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
      const result = await handleIssueOpened({ client, event });
      console.log('Issue intake result:', JSON.stringify(result));
    } catch (err) {
      console.error('Fatal error during issue intake:', err);
      process.exit(1);
    }
  });
}
