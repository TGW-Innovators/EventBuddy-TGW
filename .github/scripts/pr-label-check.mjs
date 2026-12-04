/**
 * Read-only WOCS Pull Request label check (Phase D5).
 * Validates that WOCS PRs carry the exact `wocs` label and exactly one
 * difficulty label (`level 1`, `level 2`, or `level 3`) without conflicting labels.
 * Uses bounded retry to tolerate asynchronous label updates.
 */

import { WOCS_LEVEL_LABELS, WOCS_PROGRAM_LABEL } from './lib/constants.mjs';
import { extractAllLinkedIssueNumbers } from './lib/command-parser.mjs';
import { createGitHubClient } from './lib/github-client.mjs';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Evaluates WOCS PR label state with optional bounded retries.
 *
 * @param {object} params
 * @param {ReturnType<typeof createGitHubClient>} params.client
 * @param {number} params.prNumber
 * @param {number} [params.maxAttempts=3]
 * @param {number} [params.retryDelayMs=5000]
 * @param {(ms: number) => Promise<void>} [params.sleepFn]
 * @returns {Promise<{ ok: boolean, isWocs: boolean, isDraft: boolean, labels: string[], levelLabels: string[], errors: string[], attempts: number }>}
 */
export async function checkPullRequestLabels({
  client,
  prNumber,
  maxAttempts = 3,
  retryDelayMs = 5000,
  sleepFn = defaultSleep
}) {
  let lastState = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const pr = await client.getPullRequest(prNumber);
    const prLabels = Array.isArray(pr.labels)
      ? pr.labels.map((l) => (typeof l === 'string' ? l : l.name))
      : [];
    const levelLabels = WOCS_LEVEL_LABELS.filter((l) => prLabels.includes(l));

    // Check linked issue labels to determine whether PR is in WOCS context
    let issueLabels = [];
    const linkedNumbers = extractAllLinkedIssueNumbers(pr.body);
    if (linkedNumbers.length > 0) {
      try {
        const linked = await client.getIssue(linkedNumbers[0]);
        if (linked && !linked.pull_request && Array.isArray(linked.labels)) {
          issueLabels = linked.labels.map((l) =>
            typeof l === 'string' ? l : l.name
          );
        }
      } catch {
        // Policy workflow reports missing linked issue separately; avoid crashing label check on 404
      }
    }

    const issueLevels = WOCS_LEVEL_LABELS.filter((l) =>
      issueLabels.includes(l)
    );
    const isWocs =
      prLabels.includes(WOCS_PROGRAM_LABEL) ||
      levelLabels.length > 0 ||
      issueLabels.includes(WOCS_PROGRAM_LABEL) ||
      issueLevels.length > 0;

    if (!isWocs) {
      return {
        ok: true,
        isWocs: false,
        isDraft: Boolean(pr.draft),
        labels: prLabels,
        levelLabels,
        errors: [],
        attempts: attempt
      };
    }

    const errors = [];
    if (levelLabels.length > 1) {
      errors.push(
        `Multiple WOCS difficulty labels present (${levelLabels.join(', ')}). Keep exactly one of 'level 1', 'level 2', or 'level 3'.`
      );
    }

    if (pr.draft) {
      // On drafts, fail only if conflicting multiple level labels exist
      return {
        ok: errors.length === 0,
        isWocs: true,
        isDraft: true,
        labels: prLabels,
        levelLabels,
        errors,
        attempts: attempt
      };
    }

    if (!prLabels.includes(WOCS_PROGRAM_LABEL)) {
      errors.push(`Missing required '${WOCS_PROGRAM_LABEL}' label on WOCS PR.`);
    }
    if (levelLabels.length === 0) {
      errors.push(
        "Missing WOCS difficulty label ('level 1', 'level 2', or 'level 3'). An authorized maintainer or mentor must apply '/level <1|2|3>'."
      );
    }

    lastState = {
      ok: errors.length === 0,
      isWocs: true,
      isDraft: false,
      labels: prLabels,
      levelLabels,
      errors,
      attempts: attempt
    };

    if (lastState.ok) {
      return lastState;
    }

    if (attempt < maxAttempts && retryDelayMs > 0) {
      await sleepFn(retryDelayMs);
    }
  }

  return lastState;
}

// CLI entrypoint
if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('pr-label-check.mjs')) {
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
      const result = await checkPullRequestLabels({ client, prNumber });

      for (const err of result.errors) {
        console.error(`::error::${err}`);
      }

      console.log('PR Label Check result:', JSON.stringify(result));
      if (!result.ok) {
        process.exit(1);
      }
    } catch (err) {
      console.error('Fatal error during PR label check:', err);
      process.exit(1);
    }
  });
}
