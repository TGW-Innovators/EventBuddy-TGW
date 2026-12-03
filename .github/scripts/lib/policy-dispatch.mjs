/**
 * Shared read-only workflow revalidation dispatchers.
 * Prevents stale policy / WOCS label status after bot-generated label updates,
 * maintainer `/level` commands, or issue assignment changes.
 *
 * No-loop guarantee:
 * - Only dispatches read-only validation workflows (`pull-request-policy.yml`,
 *   `pull-request-label-check.yml`), neither of which mutates labels or issues.
 */

import { extractAllLinkedIssueNumbers } from './command-parser.mjs';

/**
 * Dispatches policy (and optionally WOCS label check) revalidation for a pull request.
 */
export async function revalidatePullRequestChecks({
  client,
  prNumber,
  ref = 'main',
  includeLabelCheck = false
}) {
  if (!client || typeof client.dispatchWorkflow !== 'function' || !prNumber) {
    return { policyDispatched: false, labelCheckDispatched: false, warnings: [] };
  }

  const warnings = [];
  let policyDispatched = false;
  let labelCheckDispatched = false;

  try {
    await client.dispatchWorkflow('pull-request-policy.yml', ref, {
      pr_number: String(prNumber)
    });
    policyDispatched = true;
  } catch (err) {
    warnings.push(
      `Could not dispatch pull-request-policy.yml for PR #${prNumber}: ${err.message}`
    );
  }

  if (includeLabelCheck) {
    try {
      await client.dispatchWorkflow('pull-request-label-check.yml', ref, {
        pr_number: String(prNumber)
      });
      labelCheckDispatched = true;
    } catch (err) {
      warnings.push(
        `Could not dispatch pull-request-label-check.yml for PR #${prNumber}: ${err.message}`
      );
    }
  }

  return { policyDispatched, labelCheckDispatched, warnings };
}

/**
 * Finds all open PRs linking `issueNumber` and dispatches policy revalidation for each.
 */
export async function revalidateLinkedPullRequestsForIssue({ client, issueNumber }) {
  if (
    !client ||
    typeof client.listPullRequests !== 'function' ||
    typeof client.dispatchWorkflow !== 'function' ||
    !issueNumber
  ) {
    return { dispatchedPrNumbers: [], warnings: [] };
  }

  const warnings = [];
  const dispatchedPrNumbers = [];

  let openPrs;
  try {
    openPrs = await client.listPullRequests({ state: 'open' });
  } catch (err) {
    warnings.push(
      `Could not list open PRs to revalidate after issue #${issueNumber} assignment change: ${err.message}`
    );
    return { dispatchedPrNumbers, warnings };
  }

  const seenPrs = new Set();
  for (const pr of Array.isArray(openPrs) ? openPrs : []) {
    if (!pr || !pr.number || seenPrs.has(pr.number)) continue;
    const linked = extractAllLinkedIssueNumbers(pr.body);
    if (!linked.includes(issueNumber)) continue;

    seenPrs.add(pr.number);
    const ref = pr.base?.ref || 'main';
    const res = await revalidatePullRequestChecks({
      client,
      prNumber: pr.number,
      ref,
      includeLabelCheck: false
    });
    if (res.policyDispatched) {
      dispatchedPrNumbers.push(pr.number);
    }
    warnings.push(...res.warnings);
  }

  return { dispatchedPrNumbers, warnings };
}
