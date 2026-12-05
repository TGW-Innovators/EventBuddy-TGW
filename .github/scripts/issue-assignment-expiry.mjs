/**
 * Automated WOCS issue assignment expiry processor.
 * Scans open WOCS issues with automated `/claim` assignments, enforces the 144-hour
 * (6-day) linked-PR deadline, protects manual maintainer assignments and voluntary
 * `/unclaim` releases, recovers incomplete expiry notifications safely, and revalidates
 * affected open linked PRs after unassignment.
 */

import { extractAllLinkedIssueNumbers } from './lib/command-parser.mjs';
import {
  TRUSTED_BOT_LOGIN,
  formatExpiryOperationMetadata,
  hasAssignmentExpiredNotification,
  parseAssignmentIntentMetadata,
  parseAssignmentMetadata,
  parseExpiryOperationMetadata,
  parseVoluntaryUnclaimMetadata,
  resolveActiveAssignmentProvenance,
  resolveExpiryOperationProvenance,
  isTrustedBotComment
} from './lib/constants.mjs';
import { createGitHubClient } from './lib/github-client.mjs';
import { revalidateLinkedPullRequestsForIssue } from './lib/policy-dispatch.mjs';
import { assignmentExpiredComment } from './lib/response-templates.mjs';

function labelNameOf(label) {
  return typeof label === 'string' ? label : (label?.name || '');
}

async function listCommentsCompat(client, issueNumber) {
  if (typeof client.listIssueComments === 'function') {
    return client.listIssueComments(issueNumber);
  }
  return client.listComments(issueNumber);
}

/**
 * Scans open WOCS issues and safely expires automated assignments exceeding the 6-day deadline
 * without a qualifying linked pull request.
 */
export async function scanAndExpireAssignments({ client, options = {} }) {
  const now = options.now ? new Date(options.now) : new Date();
  const summary = {
    scanned: 0,
    expired: 0,
    skippedManual: 0,
    skippedNotExpired: 0,
    skippedProtectedByPr: 0,
    errors: []
  };

  let openWocsIssues;
  try {
    openWocsIssues = await client.listOpenWocsIssues();
  } catch (err) {
    throw new Error(`Failed to list open WOCS issues: ${err.message}`);
  }

  summary.scanned = openWocsIssues.length;

  let cachedAllPrs = null;
  let prListError = null;

  async function getRepositoryPullRequests() {
    if (cachedAllPrs !== null) {
      return cachedAllPrs;
    }
    if (prListError !== null) {
      throw prListError;
    }
    try {
      cachedAllPrs = await client.listPullRequests({ state: 'all' });
      return cachedAllPrs;
    } catch (err) {
      prListError = err;
      throw err;
    }
  }

  for (const issue of openWocsIssues) {
    try {
      const issueNumber = issue.number;

      if (issue.state !== 'open') {
        continue;
      }

      const assignees = (issue.assignees || []).map((a) => a.login);

      // Case B: Unassigned issue — recover pending expiry operation notifications safely
      if (assignees.length === 0) {
        try {
          const comments = await listCommentsCompat(client, issueNumber);

          const opRecords = [];
          for (const comment of comments) {
            if (isTrustedBotComment(comment)) {
              const op = parseExpiryOperationMetadata(comment.body);
              if (op && op.issueNumber === issueNumber) {
                opRecords.push({ comment, meta: op });
              }
            }
          }

          if (opRecords.length === 0) {
            continue;
          }

          let events;
          try {
            events = await client.listIssueEvents(issueNumber);
          } catch (err) {
            summary.errors.push(
              `Issue #${issueNumber}: Failed to retrieve issue events for notification recovery (${err.message})`
            );
            continue;
          }

          for (const opItem of opRecords) {
            const opMeta = opItem.meta;
            const opComment = opItem.comment;
            const opCreatedAtTime = new Date(opComment.created_at || opMeta.assignedAt).getTime();

            const provenance = resolveExpiryOperationProvenance({
              events,
              assignee: opMeta.assignee,
              operationMetadata: opMeta,
              maxCorrelationSkewMs: 120000,
              allowedActors: [TRUSTED_BOT_LOGIN, opMeta.assignee]
            });

            if (!provenance.verified) {
              if (provenance.reason === 'missing_actor_information') {
                summary.errors.push(
                  `Issue #${issueNumber}: Unassignment event for @${opMeta.assignee} is missing actor information`
                );
              }
              continue;
            }

            if (provenance.isManual) {
              continue;
            }

            if (now.getTime() < provenance.authoritativeExpiresAt.getTime()) {
              continue;
            }

            const unassignTime = new Date(provenance.unassignEvent.created_at).getTime();
            if (unassignTime < provenance.authoritativeExpiresAt.getTime()) {
              continue;
            }

            const alreadyNotified = hasAssignmentExpiredNotification(comments, {
              issueNumber,
              assignee: opMeta.assignee,
              assignedAt: provenance.authoritativeAssignedAt
            });
            if (alreadyNotified) {
              continue;
            }

            const opAssigneeLower = opMeta.assignee.toLowerCase();
            const voluntaryUnclaimComments = comments.filter((c) => {
              if (!isTrustedBotComment(c)) return false;
              const unclaim = parseVoluntaryUnclaimMetadata(c.body);
              if (
                !unclaim ||
                unclaim.issueNumber !== issueNumber ||
                unclaim.assignee.toLowerCase() !== opAssigneeLower
              ) {
                return false;
              }
              if (
                unclaim.assignedAt &&
                Math.abs(unclaim.assignedAt.getTime() - provenance.authoritativeAssignedAt.getTime()) > 120000
              ) {
                return false;
              }
              return true;
            });

            const matchingUnclaim = voluntaryUnclaimComments.find((uc) => {
              const ucMeta = parseVoluntaryUnclaimMetadata(uc.body);
              const ucTime = new Date(uc.created_at || ucMeta?.requestedAt || 0).getTime();
              return unassignTime >= ucTime - 2000 && unassignTime <= ucTime + 120000;
            });
            if (matchingUnclaim) {
              continue;
            }

            if (unassignTime < opCreatedAtTime - 2000) {
              continue;
            }

            let freshRecoveryPrs;
            try {
              freshRecoveryPrs = await client.listPullRequests({ state: 'all' });
            } catch (err) {
              summary.errors.push(
                `Issue #${issueNumber}: Failed to list pull requests for notification recovery (${err.message})`
              );
              continue;
            }

            const hasQualifyingPr = freshRecoveryPrs.some((pr) => {
              if (pr.user?.login?.toLowerCase() !== opAssigneeLower) return false;
              const linkedNumbers = extractAllLinkedIssueNumbers(pr.body);
              if (!linkedNumbers.includes(issueNumber)) return false;
              return (
                new Date(pr.created_at).getTime() <= provenance.authoritativeExpiresAt.getTime()
              );
            });

            if (hasQualifyingPr) {
              continue;
            }

            try {
              const notifComment = await client.createComment(
                issueNumber,
                assignmentExpiredComment(opMeta.assignee, issueNumber, {
                  assignedAt: provenance.authoritativeAssignedAt,
                  expiresAt: provenance.authoritativeExpiresAt
                })
              );
              comments.push(notifComment);
              summary.expired += 1;
            } catch (err) {
              summary.errors.push(
                `Issue #${issueNumber}: Failed to post recovered expiry notification comment (${err.message})`
              );
            }
          }
        } catch (recoverErr) {
          summary.errors.push(
            `Issue #${issueNumber}: Error during notification recovery check (${recoverErr.message})`
          );
        }
        continue;
      }

      // Case A: Multiple assignees indicate manual maintainer assignment -> preserve
      if (assignees.length > 1) {
        summary.skippedManual += 1;
        continue;
      }

      const currentAssignee = assignees[0];
      const currentAssigneeLower = currentAssignee.toLowerCase();

      let comments;
      try {
        comments = await listCommentsCompat(client, issueNumber);
      } catch (err) {
        summary.errors.push(`Issue #${issueNumber}: Failed to retrieve comments (${err.message})`);
        continue;
      }

      const assignmentRecords = [];
      for (const comment of comments) {
        if (!isTrustedBotComment(comment)) {
          continue;
        }
        const meta = parseAssignmentMetadata(comment.body);
        if (meta && meta.assignee.toLowerCase() === currentAssigneeLower) {
          assignmentRecords.push(meta);
          continue;
        }
        const intent = parseAssignmentIntentMetadata(comment.body);
        if (intent && intent.assignee.toLowerCase() === currentAssigneeLower) {
          assignmentRecords.push(intent);
        }
      }

      if (assignmentRecords.length === 0) {
        summary.skippedManual += 1;
        continue;
      }

      let events;
      try {
        events = await client.listIssueEvents(issueNumber);
      } catch (err) {
        summary.errors.push(`Issue #${issueNumber}: Failed to retrieve issue events (${err.message})`);
        continue;
      }

      const provenance = resolveActiveAssignmentProvenance({
        events,
        assignee: currentAssignee,
        metadataList: assignmentRecords,
        maxCorrelationSkewMs: 120000,
        allowedActors: [TRUSTED_BOT_LOGIN, currentAssignee]
      });

      if (!provenance.verified) {
        if (provenance.reason === 'missing_actor_information') {
          summary.errors.push(
            `Issue #${issueNumber}: Assignment event for @${currentAssignee} is missing actor information`
          );
        } else if (
          provenance.reason === 'no_assignee_events' ||
          provenance.reason === 'no_matching_metadata'
        ) {
          summary.skippedManual += 1;
        } else {
          summary.errors.push(
            `Issue #${issueNumber}: Assignment provenance could not be verified (${provenance.reason})`
          );
        }
        continue;
      }

      if (provenance.isManual) {
        summary.skippedManual += 1;
        continue;
      }

      const authoritativeAssignedAt = provenance.authoritativeAssignedAt;
      const authoritativeExpiresAt = provenance.authoritativeExpiresAt;

      if (now.getTime() < authoritativeExpiresAt.getTime()) {
        summary.skippedNotExpired += 1;
        continue;
      }

      let allPrs;
      try {
        allPrs = await getRepositoryPullRequests();
      } catch (err) {
        summary.errors.push(`Issue #${issueNumber}: Failed to list pull requests (${err.message})`);
        continue;
      }

      const qualifyingPr = allPrs.find((pr) => {
        if (pr.user?.login?.toLowerCase() !== currentAssigneeLower) return false;
        const linkedNumbers = extractAllLinkedIssueNumbers(pr.body);
        if (!linkedNumbers.includes(issueNumber)) return false;
        return new Date(pr.created_at).getTime() <= authoritativeExpiresAt.getTime();
      });

      if (qualifyingPr) {
        summary.skippedProtectedByPr += 1;
        continue;
      }

      // Safe Expiry Sequence (Steps 4-10)
      let freshIssue;
      try {
        freshIssue = await client.getIssue(issueNumber);
      } catch (err) {
        summary.errors.push(
          `Issue #${issueNumber}: Failed to re-fetch issue during unassignment check (${err.message})`
        );
        continue;
      }

      if (freshIssue.state !== 'open') continue;
      const freshLabels = (freshIssue.labels || []).map((l) => labelNameOf(l).toLowerCase());
      if (!freshLabels.includes('wocs')) continue;
      const freshAssignees = (freshIssue.assignees || []).map((a) => a.login);
      if (
        freshAssignees.length !== 1 ||
        freshAssignees[0].toLowerCase() !== currentAssigneeLower
      ) {
        continue;
      }

      let freshComments = [];
      try {
        freshComments = await listCommentsCompat(client, issueNumber);
      } catch (err) {
        summary.errors.push(
          `Issue #${issueNumber}: Failed to list comments before expiry operation (${err.message})`
        );
        continue;
      }

      const existingOpRecord = freshComments.find((c) => {
        if (!isTrustedBotComment(c)) return false;
        const op = parseExpiryOperationMetadata(c.body);
        return (
          op &&
          op.assignee.toLowerCase() === currentAssigneeLower &&
          Math.abs(op.assignedAt.getTime() - authoritativeAssignedAt.getTime()) < 2000
        );
      });

      if (!existingOpRecord) {
        const opBody = `${formatExpiryOperationMetadata({
          issueNumber,
          assignee: currentAssignee,
          assignedAt: authoritativeAssignedAt,
          expiresAt: authoritativeExpiresAt
        })}\n<!-- wocs automated expiry operation initiated for @${currentAssignee} -->`;
        try {
          await client.createComment(issueNumber, opBody);
        } catch (opErr) {
          summary.errors.push(
            `Issue #${issueNumber}: Failed to persist expiry operation record (${opErr.message}). Unassignment aborted for safety.`
          );
          continue;
        }
      }

      let preRemovalIssue;
      try {
        preRemovalIssue = await client.getIssue(issueNumber);
      } catch (err) {
        summary.errors.push(
          `Issue #${issueNumber}: Failed to re-verify issue state before removal (${err.message})`
        );
        continue;
      }
      if (preRemovalIssue.state !== 'open') continue;

      const preRemovalLabels = (preRemovalIssue.labels || []).map((l) => labelNameOf(l).toLowerCase());
      if (!preRemovalLabels.includes('wocs')) {
        summary.errors.push(
          `Issue #${issueNumber}: WOCS label removed before assignee removal. Aborting removal for safety.`
        );
        continue;
      }

      const preRemovalAssignees = (preRemovalIssue.assignees || []).map((a) => a.login);
      if (
        preRemovalAssignees.length !== 1 ||
        preRemovalAssignees[0].toLowerCase() !== currentAssigneeLower
      ) {
        continue;
      }

      let freshPrs;
      try {
        freshPrs = await client.listPullRequests({ state: 'all' });
      } catch (err) {
        summary.errors.push(
          `Issue #${issueNumber}: Failed to query fresh pull requests before unassignment (${err.message}). Unassignment aborted for contributor protection.`
        );
        continue;
      }

      const hasQualifyingPrNow = freshPrs.some((pr) => {
        if (pr.user?.login?.toLowerCase() !== currentAssigneeLower) return false;
        const linkedNumbers = extractAllLinkedIssueNumbers(pr.body);
        if (!linkedNumbers.includes(issueNumber)) return false;
        return new Date(pr.created_at).getTime() <= authoritativeExpiresAt.getTime();
      });
      if (hasQualifyingPrNow) {
        summary.skippedProtectedByPr += 1;
        continue;
      }

      let preRemovalEvents;
      try {
        preRemovalEvents = await client.listIssueEvents(issueNumber);
      } catch (err) {
        summary.errors.push(
          `Issue #${issueNumber}: Failed to retrieve fresh issue events before unassignment (${err.message}). Unassignment aborted for safety.`
        );
        continue;
      }

      const preRemovalProvenance = resolveActiveAssignmentProvenance({
        events: preRemovalEvents,
        assignee: currentAssignee,
        metadataList: assignmentRecords,
        maxCorrelationSkewMs: 120000,
        allowedActors: [TRUSTED_BOT_LOGIN, currentAssignee]
      });

      if (!preRemovalProvenance.verified) {
        summary.errors.push(
          `Issue #${issueNumber}: Pre-removal assignment provenance could not be verified (${preRemovalProvenance.reason}). Aborting removal for safety.`
        );
        continue;
      }

      if (preRemovalProvenance.isManual) {
        summary.skippedManual += 1;
        continue;
      }

      if (preRemovalProvenance.authoritativeAssignedAt.getTime() !== authoritativeAssignedAt.getTime()) {
        summary.errors.push(
          `Issue #${issueNumber}: Assignment cycle changed before unassignment. Aborting removal for safety.`
        );
        continue;
      }

      try {
        await client.removeAssignees(issueNumber, [currentAssignee]);
      } catch (err) {
        summary.errors.push(
          `Issue #${issueNumber}: GitHub API removeAssignees failed (${err.message})`
        );
        continue;
      }

      let verifiedIssue;
      try {
        verifiedIssue = await client.getIssue(issueNumber);
      } catch (err) {
        summary.errors.push(
          `Issue #${issueNumber}: Failed to re-verify issue state after unassignment (${err.message})`
        );
        continue;
      }

      const verifiedAssignees = (verifiedIssue.assignees || []).map((a) => a.login.toLowerCase());
      if (verifiedAssignees.includes(currentAssigneeLower)) {
        summary.errors.push(
          `Issue #${issueNumber}: Contributor @${currentAssignee} is still assigned after removal attempt`
        );
        continue;
      }

      let postComments = [];
      try {
        postComments = await listCommentsCompat(client, issueNumber);
      } catch {
        postComments = [];
      }

      const alreadyNotified = hasAssignmentExpiredNotification(postComments, {
        issueNumber,
        assignee: currentAssignee,
        assignedAt: authoritativeAssignedAt
      });

      if (!alreadyNotified) {
        try {
          await client.createComment(
            issueNumber,
            assignmentExpiredComment(currentAssignee, issueNumber, {
              assignedAt: authoritativeAssignedAt,
              expiresAt: authoritativeExpiresAt
            })
          );
        } catch (err) {
          summary.errors.push(
            `Issue #${issueNumber}: Failed to post expiry notification comment (${err.message})`
          );
        }
      }

      const dispatchRes = await revalidateLinkedPullRequestsForIssue({
        client,
        issueNumber
      });
      for (const warn of dispatchRes.warnings) {
        console.warn(`::warning::${warn}`);
      }

      summary.expired += 1;
    } catch (issueErr) {
      summary.errors.push(`Issue #${issue.number}: Unexpected error (${issueErr.message})`);
    }
  }

  return summary;
}

// CLI entrypoint
if (process.env.GITHUB_REPOSITORY && process.argv[1]?.endsWith('issue-assignment-expiry.mjs')) {
  (async () => {
    try {
      const token = process.env.GITHUB_TOKEN;
      const repo = process.env.GITHUB_REPOSITORY;

      if (!token || !repo) {
        console.error('Missing GITHUB_TOKEN or GITHUB_REPOSITORY.');
        process.exit(1);
      }

      const client = createGitHubClient(token, repo);
      console.log(`Starting automated WOCS assignment expiry scan for ${repo}...`);
      const summary = await scanAndExpireAssignments({ client });
      console.log('Assignment Expiry Summary:', JSON.stringify(summary, null, 2));

      if (summary.errors.length > 0) {
        console.error(`Errors encountered during scan (${summary.errors.length}):`, summary.errors);
        process.exit(1);
      }
    } catch (err) {
      console.error('Fatal error during assignment expiry execution:', err);
      process.exit(1);
    }
  })();
}
