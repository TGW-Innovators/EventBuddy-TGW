/**
 * Issue & PR comment command automation.
 *
 * Supported issue commands:
 *   /claim              - Self-assigns commenting contributor (enforces WOCS labels, 3-issue quota,
 *                         durable intent, event provenance, and 6-day PR window on WOCS issues;
 *                         preserves lightweight claim + WhatsApp confirmation on non-WOCS issues)
 *   /assign @username   - Maintainer/mentor-only manual issue assignment (exempt from auto-expiry)
 *   /unclaim            - Removes caller's own assignment (persists voluntary-unclaim metadata)
 *   /unassign @username - Maintainer/mentor-only removal of an assignee
 *   /status             - Reports live state, assignees, labels, and WOCS eligibility
 *   /help               - Displays command usage
 *
 * Supported PR commands:
 *   /level 1|2|3        - Maintainer/mentor-only WOCS label & difficulty assignment + policy re-evaluation
 */

import {
  ASSIGNMENT_PR_WINDOW_MS,
  MAINTAINER_PERMISSION_LEVELS,
  MAX_ACTIVE_WOCS_ISSUES,
  TRUSTED_BOT_LOGIN,
  WOCS_LEVEL_LABELS,
  WOCS_PROGRAM_LABEL,
  formatAssignmentIntentMetadata,
  formatVoluntaryUnclaimMetadata,
  isTrustedBotActor,
  isTrustedBotComment,
  parseAssignmentIntentMetadata,
  parseAssignmentMetadata,
  resolveActiveAssignmentProvenance
} from './lib/constants.mjs';
import {
  extractAllLinkedIssueNumbers,
  parseCommand,
  parseUsernameArg
} from './lib/command-parser.mjs';
import { createGitHubClient } from './lib/github-client.mjs';
import {
  revalidateLinkedPullRequestsForIssue,
  revalidatePullRequestChecks
} from './lib/policy-dispatch.mjs';
import {
  buildAssignmentIntentMarker,
  buildClaimConfirmationMarker,
  claimAmbiguousWarningComment,
  claimConfirmationFailedComment,
  claimFailedComment,
  claimProcessingComment,
  claimSuccessComment,
  helpCommandComment,
  issueNotClaimableComment,
  maxWocsIssuesReachedComment,
  statusCommandComment,
  wocsClaimSuccessComment
} from './lib/response-templates.mjs';

const WOCS_LEVEL_SET = new Set(WOCS_LEVEL_LABELS.map((l) => l.toLowerCase()));

function labelNameOf(label) {
  return typeof label === 'string' ? label : (label?.name || '');
}

async function listCommentsCompat(client, issueNumber) {
  if (typeof client.listIssueComments === 'function') {
    return client.listIssueComments(issueNumber);
  }
  return client.listComments(issueNumber);
}

async function updateOrPostComment(client, issueNumber, commentId, body) {
  if (commentId && typeof client.updateComment === 'function') {
    try {
      return await client.updateComment(commentId, body);
    } catch (err) {
      console.warn(
        `Failed to update comment #${commentId} in-place (${err.message}); falling back to createComment.`
      );
    }
  }
  return client.createComment(issueNumber, body);
}

/**
 * Checks whether a GitHub user is authorized as a maintainer or confirmed mentor.
 * Collaborator permissions explicitly require admin, maintain, or write access
 * (triage and read are NOT authorized).
 */
export async function isAuthorizedMaintainer(client, username, confirmedMentors = []) {
  if (!username) return false;
  const normalized = username.toLowerCase();

  const mentorSet = new Set(
    (Array.isArray(confirmedMentors) ? confirmedMentors : [])
      .map((m) => String(m).trim().replace(/^@/, '').toLowerCase())
      .filter(Boolean)
  );
  if (mentorSet.has(normalized)) {
    return true;
  }

  const permData = await client.getCollaboratorPermission(username);
  const perm =
    typeof permData === 'string'
      ? permData
      : (permData?.permission || permData?.role_name || 'none');
  return MAINTAINER_PERMISSION_LEVELS.has(String(perm).toLowerCase());
}

/**
 * Parses configured mentor allowlist from CONFIRMED_MENTORS env variable.
 */
export function parseMentorAllowlist(rawEnv) {
  if (!rawEnv || typeof rawEnv !== 'string') return [];
  return rawEnv
    .split(',')
    .map((item) => item.trim().replace(/^@/, ''))
    .filter(Boolean);
}

/**
 * Safely rolls back an automated assignment only when sole-assignee & provenance checks pass.
 */
async function executeAssignmentRollback(
  client,
  issueNumber,
  commentAuthor,
  { intentTimestamp, expectedEvent, maxCorrelationSkewMs = 120000 } = {}
) {
  const authorLower = commentAuthor.toLowerCase();
  let liveIssue;
  try {
    liveIssue = await client.getIssue(issueNumber);
  } catch (err) {
    return {
      status: 'failed',
      verified: false,
      message: `Failed to re-fetch issue #${issueNumber} before rollback (${err.message})`
    };
  }

  const liveAssignees = (liveIssue.assignees || []).map((a) => a.login);
  if (liveAssignees.length === 0) {
    return {
      status: 'success',
      verified: true,
      message: `No assignees present on issue #${issueNumber}`
    };
  }

  if (liveAssignees.length !== 1 || liveAssignees[0].toLowerCase() !== authorLower) {
    return {
      status: 'skipped_other_assignee',
      verified: false,
      message: `Contributor @${commentAuthor} is not the sole assignee on issue #${issueNumber} (current: ${liveAssignees.join(', ')}). Rollback aborted to protect other assignees.`
    };
  }

  if (typeof client.listIssueEvents === 'function') {
    let events;
    try {
      events = await client.listIssueEvents(issueNumber);
    } catch (err) {
      return {
        status: 'unverified_provenance',
        verified: false,
        message: `Failed to retrieve issue events for rollback provenance check (${err.message}). Rollback aborted to preserve manual assignment.`
      };
    }

    if (!Array.isArray(events) || events.length === 0) {
      return {
        status: 'unverified_provenance',
        verified: false,
        message: `No issue events found for issue #${issueNumber}. Rollback aborted to preserve manual assignment.`
      };
    }

    const relevantEvents = events.filter(
      (e) =>
        e &&
        e.assignee?.login?.toLowerCase() === authorLower &&
        (e.event === 'assigned' || e.event === 'unassigned')
    );

    if (relevantEvents.length === 0) {
      return {
        status: 'unverified_provenance',
        verified: false,
        message: `No assignment event history found for @${commentAuthor} on issue #${issueNumber}. Rollback aborted.`
      };
    }

    relevantEvents.sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
    const latestEvent = relevantEvents[relevantEvents.length - 1];

    if (latestEvent.event !== 'assigned') {
      return {
        status: 'unverified_provenance',
        verified: false,
        message: `Latest event for @${commentAuthor} is not an assignment event (${latestEvent.event}). Rollback aborted.`
      };
    }

    if (!latestEvent.actor) {
      return {
        status: 'unverified_provenance',
        verified: false,
        message: `Latest assignment event for @${commentAuthor} is missing actor information. Rollback aborted.`
      };
    }

    if (expectedEvent) {
      const expectedTime = new Date(expectedEvent.created_at).getTime();
      const latestTime = new Date(latestEvent.created_at).getTime();
      const matchesExpected =
        latestEvent.event === expectedEvent.event &&
        latestEvent.assignee?.login?.toLowerCase() === expectedEvent.assignee?.login?.toLowerCase() &&
        latestEvent.actor?.login?.toLowerCase() === expectedEvent.actor?.login?.toLowerCase() &&
        Math.abs(latestTime - expectedTime) <= 2000;

      if (!matchesExpected) {
        return {
          status: 'skipped_manual_assignment',
          verified: false,
          message: `Assignment for @${commentAuthor} on issue #${issueNumber} was created or modified by @${latestEvent.actor.login}. Rollback aborted to preserve manual assignment.`
        };
      }
    } else {
      const isAllowedActor =
        isTrustedBotActor(latestEvent.actor) ||
        latestEvent.actor?.login?.toLowerCase() === authorLower;
      if (!isAllowedActor) {
        return {
          status: 'skipped_manual_assignment',
          verified: false,
          message: `Assignment for @${commentAuthor} on issue #${issueNumber} was created or modified by @${latestEvent.actor.login}. Rollback aborted to preserve manual assignment.`
        };
      }

      if (intentTimestamp) {
        const eventTime = new Date(latestEvent.created_at).getTime();
        const intentTime =
          intentTimestamp instanceof Date
            ? intentTimestamp.getTime()
            : new Date(intentTimestamp).getTime();
        if (Math.abs(eventTime - intentTime) > maxCorrelationSkewMs) {
          return {
            status: 'unverified_provenance',
            verified: false,
            message: `Latest assignment event timestamp (${latestEvent.created_at}) differs from current claim intent (${new Date(intentTime).toISOString()}). Rollback aborted.`
          };
        }
      } else if (latestEvent.actor?.login?.toLowerCase() === authorLower) {
        return {
          status: 'unverified_provenance',
          verified: false,
          message: 'Cannot verify assignment provenance without intent timestamp. Rollback aborted.'
        };
      }
    }
  }

  try {
    await client.removeAssignees(issueNumber, [liveAssignees[0]]);
  } catch (err) {
    return {
      status: 'failed',
      verified: false,
      message: `GitHub API removeAssignees failed (${err.message})`
    };
  }

  let verifiedIssue;
  try {
    verifiedIssue = await client.getIssue(issueNumber);
  } catch (err) {
    return {
      status: 'unverified',
      verified: false,
      message: `Assignee removal called, but verification re-fetch failed (${err.message})`
    };
  }

  const verifiedAssignees = (verifiedIssue.assignees || []).map((a) => a.login.toLowerCase());
  if (verifiedAssignees.includes(authorLower)) {
    return {
      status: 'failed',
      verified: false,
      message: `Contributor @${commentAuthor} remains assigned on issue #${issueNumber} after removal attempt`
    };
  }

  return {
    status: 'success',
    verified: true,
    message: `Assignment for @${commentAuthor} on issue #${issueNumber} was safely rolled back and verified`
  };
}

/**
 * Simple single-contributor assignment helper used for non-WOCS maintenance issues
 * and maintainer-authorized `/assign @user`.
 */
async function assignSingleContributorSafely({ client, issueNumber, targetUser }) {
  await client.addAssignees(issueNumber, [targetUser]);
  const verifiedIssue = await client.getIssue(issueNumber);
  const verifiedAssignees = Array.isArray(verifiedIssue?.assignees)
    ? verifiedIssue.assignees.map((a) => a.login)
    : [];

  const targetLower = targetUser.toLowerCase();
  const matchedLogin = verifiedAssignees.find(
    (login) => login.toLowerCase() === targetLower
  );

  if (!matchedLogin) {
    return {
      ok: false,
      reason: 'verification_failed',
      verifiedAssignees
    };
  }

  if (verifiedAssignees.length > 1) {
    await client.removeAssignees(issueNumber, [matchedLogin]);
    const afterRollback = await client.getIssue(issueNumber);
    const remaining = (afterRollback?.assignees || [])
      .map((a) => `@${a.login}`)
      .join(', ');
    return {
      ok: false,
      reason: 'race_rolled_back',
      remaining
    };
  }

  return {
    ok: true,
    assignedLogin: matchedLogin
  };
}

/**
 * Finds trusted bot confirmation for an already-assigned contributor on `issueNumber`.
 */
function hasTrustedClaimConfirmation(comments, assignee, issueNumber, isWocsScoped) {
  const targetLower = assignee.toLowerCase();
  const marker = buildClaimConfirmationMarker(assignee, issueNumber);
  return comments.some((c) => {
    if (!isTrustedBotComment(c) || typeof c.body !== 'string') return false;
    if (c.body.includes(marker)) return true;
    if (isWocsScoped) {
      const meta = parseAssignmentMetadata(c.body);
      if (
        meta &&
        meta.assignee.toLowerCase() === targetLower &&
        (!meta.issueNumber || meta.issueNumber === issueNumber)
      ) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Extracts trusted WOCS assignment records (confirmation or intent) matching `assignee`.
 */
function collectTrustedBotAssignmentRecords(comments, assignee) {
  const targetLower = assignee.toLowerCase();
  const records = [];
  for (const comment of comments) {
    if (!isTrustedBotComment(comment)) continue;
    const meta = parseAssignmentMetadata(comment.body);
    if (meta && meta.assignee.toLowerCase() === targetLower) {
      records.push(meta);
      continue;
    }
    const intent = parseAssignmentIntentMetadata(comment.body);
    if (intent && intent.assignee.toLowerCase() === targetLower) {
      records.push(intent);
    }
  }
  return records;
}

/**
 * Handles `/claim` on a WOCS-scoped issue with 3-issue quota, durable intent,
 * event-anchored 144h timestamp, and race/rollback guarantees.
 */
async function handleWocsClaim({ client, issue, commenterLogin, nowOverride }) {
  const issueNumber = issue.number;
  const labels = (issue.labels || []).map((l) => labelNameOf(l).toLowerCase()).filter(Boolean);
  const hasWocs = labels.includes(WOCS_PROGRAM_LABEL);
  const difficultyLevels = WOCS_LEVEL_LABELS.filter((lvl) => labels.includes(lvl));

  if (!hasWocs) {
    await client.createComment(
      issueNumber,
      issueNotClaimableComment(
        'This issue carries a WOCS difficulty label without the mandatory `wocs` label and cannot be claimed automatically.',
        client.owner,
        client.repo
      )
    );
    return { handled: false, action: 'claim_rejected_missing_wocs', reason: 'Missing wocs label' };
  }

  if (difficultyLevels.length === 0) {
    await client.createComment(
      issueNumber,
      issueNotClaimableComment(
        'This WOCS issue does not have an approved difficulty label (`level 1`, `level 2`, or `level 3`). A project maintainer or mentor must apply a difficulty level before claiming.',
        client.owner,
        client.repo
      )
    );
    return { handled: false, action: 'claim_rejected_missing_level', reason: 'Missing WOCS level label' };
  }

  if (difficultyLevels.length > 1) {
    await client.createComment(
      issueNumber,
      issueNotClaimableComment(
        `This WOCS issue has conflicting difficulty labels (\`${difficultyLevels.join(', ')}\`). A maintainer must resolve these before claiming.`,
        client.owner,
        client.repo
      )
    );
    return {
      handled: false,
      action: 'claim_rejected_conflicting_levels',
      reason: 'Conflicting WOCS level labels'
    };
  }

  // Enforce max 3 concurrent open WOCS issues via complete pagination (fail closed on error)
  let activeWocsIssues;
  try {
    activeWocsIssues = await client.listOpenWocsIssuesForAssignee(commenterLogin);
  } catch (err) {
    await client.createComment(
      issueNumber,
      `@${commenterLogin} Could not verify your active WOCS issue count due to a GitHub API error (${err.message}). Please try again shortly.`
    );
    return { handled: false, action: 'claim_failed_pagination_error', reason: err.message };
  }

  const otherActiveIssues = (Array.isArray(activeWocsIssues) ? activeWocsIssues : []).filter(
    (i) => i && i.number !== issueNumber
  );

  if (otherActiveIssues.length >= MAX_ACTIVE_WOCS_ISSUES) {
    await client.createComment(
      issueNumber,
      maxWocsIssuesReachedComment(commenterLogin, otherActiveIssues.length, MAX_ACTIVE_WOCS_ISSUES)
    );
    return {
      handled: false,
      action: 'claim_rejected_max_issues',
      reason: `Contributor reached max ${MAX_ACTIVE_WOCS_ISSUES} active WOCS issues`
    };
  }

  // Transaction Phase 1: Persist durable intent metadata before modifying assignees
  const intentTimestamp = nowOverride ? new Date(nowOverride) : new Date();
  const estimatedExpiresAt = new Date(intentTimestamp.getTime() + ASSIGNMENT_PR_WINDOW_MS);
  const intentRecord = formatAssignmentIntentMetadata({
    issueNumber,
    assignee: commenterLogin,
    assignedAt: intentTimestamp,
    expiresAt: estimatedExpiresAt
  });

  let intentComment;
  try {
    intentComment = await client.createComment(
      issueNumber,
      `${intentRecord}\n<!-- assignment intent established for @${commenterLogin} -->\n\n${claimProcessingComment(commenterLogin)}`
    );
  } catch (intentErr) {
    await client.createComment(
      issueNumber,
      `@${commenterLogin} Automated assignment could not be initiated due to a GitHub API error (${intentErr.message}). Please try again shortly.`
    );
    return { handled: false, action: 'claim_failed_intent_error', reason: intentErr.message };
  }

  const intentCreatedAt = intentComment?.created_at
    ? new Date(intentComment.created_at)
    : intentTimestamp;

  // Transaction Phase 2: Perform GitHub assignment
  let addAssigneesError = null;
  try {
    await client.addAssignees(issueNumber, [commenterLogin]);
  } catch (err) {
    addAssigneesError = err;
  }

  if (addAssigneesError) {
    let reconciledIssue = null;
    try {
      reconciledIssue = await client.getIssue(issueNumber);
    } catch (getErr) {
      console.warn(
        `Could not re-fetch issue #${issueNumber} after addAssignees error: ${getErr.message}`
      );
    }

    const reconciledAssignees = (reconciledIssue?.assignees || []).map((a) => a.login);
    const assignedDespiteError = reconciledAssignees.some(
      (l) => l.toLowerCase() === commenterLogin.toLowerCase()
    );

    if (assignedDespiteError) {
      const rollback = await executeAssignmentRollback(client, issueNumber, commenterLogin, {
        intentTimestamp: intentCreatedAt
      });
      const failureText = claimConfirmationFailedComment(
        commenterLogin,
        issueNumber,
        `Assignment API error (${addAssigneesError.message || 'Unknown error'})`,
        { verified: rollback.verified, rollbackMessage: rollback.message }
      );
      const finalBody = rollback.verified
        ? failureText
        : `${intentRecord}\n<!-- assignment intent established for @${commenterLogin} -->\n\n${failureText}`;
      await updateOrPostComment(client, issueNumber, intentComment?.id, finalBody);

      if (rollback.verified) {
        return {
          handled: false,
          action: 'claim_failed_api_error',
          reason: addAssigneesError.message
        };
      }
      throw new Error(
        `addAssignees failed on issue #${issueNumber} (${addAssigneesError.message}), but assignee was present. Rollback could not be verified (${rollback.message}).`
      );
    }

    const failBody = !reconciledIssue
      ? `${intentRecord}\n<!-- assignment intent established for @${commenterLogin} -->\n\n${claimFailedComment(commenterLogin, issueNumber, addAssigneesError.message || 'Unknown error')}`
      : claimFailedComment(commenterLogin, issueNumber, addAssigneesError.message || 'Unknown error');

    await updateOrPostComment(client, issueNumber, intentComment?.id, failBody);
    return {
      handled: false,
      action: 'claim_failed_api_error',
      reason: addAssigneesError.message
    };
  }

  // Transaction Phase 3: Fresh verification, race checks, and confirmation
  let updatedIssue;
  try {
    updatedIssue = await client.getIssue(issueNumber);
  } catch (fetchErr) {
    const rollback = await executeAssignmentRollback(client, issueNumber, commenterLogin, {
      intentTimestamp: intentCreatedAt
    });
    const failureNotice = claimConfirmationFailedComment(
      commenterLogin,
      issueNumber,
      `Post-assignment verification fetch failed (${fetchErr.message})`,
      { verified: rollback.verified, rollbackMessage: rollback.message }
    );
    const commentBody = rollback.verified
      ? failureNotice
      : `${intentRecord}\n<!-- assignment intent established for @${commenterLogin} -->\n\n${failureNotice}`;
    await updateOrPostComment(client, issueNumber, intentComment?.id, commentBody);
    throw new Error(
      `Post-assignment verification failed on issue #${issueNumber} (${fetchErr.message}).`
    );
  }

  const updatedAssignees = (updatedIssue.assignees || []).map((a) => a.login);
  const callerLower = commenterLogin.toLowerCase();
  const matchedLogin = updatedAssignees.find((l) => l.toLowerCase() === callerLower);

  // Concurrent race guard (never leaves multiple assignees)
  if (matchedLogin && updatedAssignees.length > 1) {
    let issueEvents = [];
    if (typeof client.listIssueEvents === 'function') {
      try {
        issueEvents = await client.listIssueEvents(issueNumber);
      } catch (evErr) {
        console.warn(
          `Failed to retrieve events for race provenance check on #${issueNumber}: ${evErr.message}`
        );
      }
    }

    const otherAssignees = updatedAssignees.filter((login) => login.toLowerCase() !== callerLower);
    const otherLowerSet = new Set(otherAssignees.map((l) => l.toLowerCase()));

    const botAssignAuthorEvents = (issueEvents || []).filter(
      (e) =>
        e.event === 'assigned' &&
        e.assignee?.login?.toLowerCase() === callerLower &&
        (isTrustedBotActor(e.actor) || e.actor?.login?.toLowerCase() === callerLower) &&
        new Date(e.created_at).getTime() >= intentCreatedAt.getTime() - 5000
    );
    const otherAssignEvents = (issueEvents || []).filter(
      (e) =>
        e.event === 'assigned' &&
        otherLowerSet.has(String(e.assignee?.login || '').toLowerCase())
    );

    if (
      (botAssignAuthorEvents.length > 0 && otherAssignees.length > 0 && otherAssignEvents.length > 0) ||
      typeof client.listIssueEvents !== 'function'
    ) {
      await client.removeAssignees(issueNumber, [matchedLogin]);
      const postRaceIssue = await client.getIssue(issueNumber);
      const postRaceAssignees = (postRaceIssue.assignees || []).map((a) => a.login);
      const callerStillPresent = postRaceAssignees.some((l) => l.toLowerCase() === callerLower);
      const othersIntact = otherAssignees.every((o) =>
        postRaceAssignees.some((l) => l.toLowerCase() === o.toLowerCase())
      );

      if (!callerStillPresent && othersIntact) {
        await updateOrPostComment(
          client,
          issueNumber,
          intentComment?.id,
          `@${commenterLogin} This issue was concurrently assigned to @${otherAssignees[0]}. Preserved existing assignment without overwriting.`
        );
        return { handled: false, action: 'claim_rolled_back_race' };
      }
      throw new Error(
        `Concurrent manual assignment race on issue #${issueNumber}: rollback could not be verified.`
      );
    }

    const raceNotice = `Hi @${commenterLogin}, an ambiguous concurrent assignment was detected with multiple assignees (${updatedAssignees.join(', ')}). Automation aborted rollback to avoid removing manual assignments.`;
    await updateOrPostComment(
      client,
      issueNumber,
      intentComment?.id,
      `${intentRecord}\n<!-- assignment intent established for @${commenterLogin} -->\n\n${raceNotice}`
    );
    return { handled: false, action: 'claim_ambiguous_race_error' };
  }

  if (matchedLogin && updatedAssignees.length === 1) {
    let matchingEvent = null;
    if (typeof client.listIssueEvents === 'function') {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const events = await client.listIssueEvents(issueNumber);
          const candidates = (events || []).filter(
            (e) =>
              e.event === 'assigned' &&
              e.assignee?.login?.toLowerCase() === callerLower &&
              (isTrustedBotActor(e.actor) || e.actor?.login?.toLowerCase() === callerLower) &&
              new Date(e.created_at).getTime() >= intentCreatedAt.getTime() - 2000
          );
          if (candidates.length > 0) {
            candidates.sort(
              (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
            );
            matchingEvent = candidates[0];
            break;
          }
        } catch (evErr) {
          console.warn(
            `Attempt ${attempt} to list issue events on #${issueNumber} failed: ${evErr.message}`
          );
        }
      }
    }

    if (!matchingEvent) {
      const warningNotice = claimAmbiguousWarningComment(
        matchedLogin,
        issueNumber,
        'Authoritative assignment event could not be verified in issue events history. Assignment remains active pending maintainer confirmation.'
      );
      await updateOrPostComment(
        client,
        issueNumber,
        intentComment?.id,
        `${intentRecord}\n<!-- assignment intent established for @${matchedLogin} -->\n\n${warningNotice}`
      );
      return { handled: true, action: 'claim_unverified', warning: true, assignee: matchedLogin };
    }

    const authoritativeAssignedAt = new Date(matchingEvent.created_at);
    const authoritativeExpiresAt = new Date(
      authoritativeAssignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS
    );

    try {
      await updateOrPostComment(
        client,
        issueNumber,
        intentComment?.id,
        wocsClaimSuccessComment(matchedLogin, issueNumber, client.owner, client.repo, {
          assignedAt: authoritativeAssignedAt,
          expiresAt: authoritativeExpiresAt
        })
      );
    } catch (commentErr) {
      const rollback = await executeAssignmentRollback(client, issueNumber, matchedLogin, {
        intentTimestamp: intentCreatedAt,
        expectedEvent: matchingEvent
      });
      const failureBody = claimConfirmationFailedComment(
        matchedLogin,
        issueNumber,
        commentErr.message,
        { verified: rollback.verified, rollbackMessage: rollback.message }
      );
      const finalFailureBody = rollback.verified
        ? failureBody
        : `${intentRecord}\n<!-- assignment intent established for @${matchedLogin} -->\n\n${failureBody}`;
      try {
        await client.createComment(issueNumber, finalFailureBody);
      } catch (visErr) {
        console.error(`Failed to publish rollback notice: ${visErr.message}`);
      }
      if (rollback.verified) {
        throw new Error(
          `Assignment confirmation comment failed on issue #${issueNumber} (${commentErr.message}). Assignment was rolled back and verified.`
        );
      }
      throw new Error(
        `Assignment confirmation comment failed on issue #${issueNumber} (${commentErr.message}). Rollback could not be verified (${rollback.message}).`
      );
    }

    const reval = await revalidateLinkedPullRequestsForIssue({ client, issueNumber });
    for (const warn of reval.warnings) {
      console.warn(`::warning::${warn}`);
    }

    return {
      handled: true,
      action: 'claimed',
      assignee: matchedLogin,
      revalidatedPrs: reval.dispatchedPrNumbers
    };
  }

  if (updatedAssignees.length > 0 && !matchedLogin) {
    await updateOrPostComment(
      client,
      issueNumber,
      intentComment?.id,
      `@${commenterLogin} This issue is already assigned to @${updatedAssignees[0]}. Existing assignments are preserved.`
    );
    return { handled: false, action: 'claim_lost_race' };
  }

  await updateOrPostComment(
    client,
    issueNumber,
    intentComment?.id,
    `@${commenterLogin} Assignment could not be verified on issue #${issueNumber}. Please check issue permissions or contact a maintainer.`
  );
  return { handled: false, reason: 'Assignment verification failed' };
}

/**
 * Handles `issue_comment: created` events safely.
 */
export async function handleIssueComment({
  client,
  event,
  confirmedMentors = [],
  options = {}
}) {
  const { action, issue, comment } = event || {};

  if (action !== 'created') {
    return { handled: false, reason: `Ignored action: ${action}` };
  }

  if (!issue || !issue.number || !comment) {
    throw new Error('Malformed issue_comment payload: missing issue or comment.');
  }

  const commenter = comment.user;
  if (!commenter || !commenter.login || commenter.type === 'Bot' || commenter.login.endsWith('[bot]')) {
    return { handled: false, reason: 'Ignored bot comment' };
  }

  const parsed = parseCommand(comment.body);
  if (!parsed) {
    return { handled: false, reason: 'No standalone command found' };
  }

  const isPullRequest = Boolean(issue.pull_request);
  const { command, args } = parsed;

  // -------------------------------------------------------------------------
  // /help
  // -------------------------------------------------------------------------
  if (command === 'help') {
    await client.createComment(issue.number, helpCommandComment());
    return { handled: true, action: 'help_posted' };
  }

  // -------------------------------------------------------------------------
  // /status
  // -------------------------------------------------------------------------
  if (command === 'status') {
    const freshIssue = await client.getIssue(issue.number);
    const labelNames = Array.isArray(freshIssue.labels)
      ? freshIssue.labels.map((l) => labelNameOf(l).toLowerCase())
      : [];
    const isWocsScoped =
      !isPullRequest &&
      (labelNames.includes(WOCS_PROGRAM_LABEL) ||
        WOCS_LEVEL_LABELS.some((lvl) => labelNames.includes(lvl)));

    let requesterActiveCount;
    let requesterEligible = true;
    let requesterBlockReason = '';

    if (isWocsScoped && typeof client.listOpenWocsIssuesForAssignee === 'function') {
      try {
        const activeWocs = await client.listOpenWocsIssuesForAssignee(commenter.login);
        const otherActive = (Array.isArray(activeWocs) ? activeWocs : []).filter(
          (i) => i && i.number !== issue.number
        );
        requesterActiveCount = otherActive.length;
        if (requesterActiveCount >= MAX_ACTIVE_WOCS_ISSUES) {
          requesterEligible = false;
          requesterBlockReason = `You currently have ${requesterActiveCount} active WOCS issues assigned (maximum: ${MAX_ACTIVE_WOCS_ISSUES})`;
        }
      } catch (err) {
        requesterActiveCount = 0;
        requesterEligible = false;
        requesterBlockReason = `Could not verify active WOCS count (${err.message})`;
      }
    }

    await client.createComment(
      issue.number,
      statusCommandComment({
        issue: freshIssue,
        isPullRequest,
        requester: commenter.login,
        requesterActiveCount,
        requesterEligible,
        requesterBlockReason
      })
    );
    return { handled: true, action: 'status_posted' };
  }

  // -------------------------------------------------------------------------
  // /level <1|2|3> (Pull Requests ONLY)
  // -------------------------------------------------------------------------
  if (command === 'level') {
    if (!isPullRequest) {
      await client.createComment(
        issue.number,
        `@${commenter.login} \`/level\` applies only to **pull requests**, not issues.`
      );
      return { handled: false, reason: '/level invoked on an issue' };
    }

    const levelArg = args.length === 1 ? args[0] : null;
    if (!['1', '2', '3'].includes(levelArg)) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Invalid usage. Specify exactly one level: \`/level 1\`, \`/level 2\`, or \`/level 3\`.`
      );
      return { handled: false, reason: 'Invalid /level argument' };
    }

    const authorized = await isAuthorizedMaintainer(
      client,
      commenter.login,
      confirmedMentors
    );
    if (!authorized) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Only repository maintainers (write/maintain/admin) or confirmed mentors may assign official WOCS difficulty labels.`
      );
      return { handled: false, reason: 'Unauthorized /level attempt' };
    }

    const requestedLabel = `level ${levelArg}`;
    const freshPr = await client.getPullRequest(issue.number);
    const linkedIssueNumbers = extractAllLinkedIssueNumbers(freshPr.body);

    if (linkedIssueNumbers.length === 0) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Cannot apply WOCS level: this PR must reference a linked issue (e.g., \`Closes #123\`).`
      );
      return { handled: false, reason: 'Missing linked issue on PR' };
    }

    const primaryLinkedNumber = linkedIssueNumbers[0];
    const linkedIssue = await client.getIssue(primaryLinkedNumber);

    if (!linkedIssue || linkedIssue.pull_request) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Linked reference \`#${primaryLinkedNumber}\` is not a valid issue (pull requests cannot satisfy linked-issue requirements).`
      );
      return { handled: false, reason: 'Invalid linked issue reference' };
    }

    const prAuthorLogin = freshPr.user?.login?.toLowerCase();
    const issueAssignees = Array.isArray(linkedIssue.assignees)
      ? linkedIssue.assignees.map((a) => a.login.toLowerCase())
      : [];

    if (!prAuthorLogin || !issueAssignees.includes(prAuthorLogin)) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Linked issue #${primaryLinkedNumber} is not assigned to PR author @${freshPr.user?.login || 'unknown'}. Assign the issue first per \`CONTRIBUTING.md\` before applying WOCS level labels.`
      );
      return { handled: false, reason: 'Linked issue not assigned to PR author' };
    }

    const currentLabels = Array.isArray(freshPr.labels)
      ? freshPr.labels.map(labelNameOf)
      : [];

    for (const levelLabel of WOCS_LEVEL_LABELS) {
      if (levelLabel !== requestedLabel && currentLabels.includes(levelLabel)) {
        await client.removeLabel(issue.number, levelLabel);
      }
    }

    const toAdd = [];
    if (!currentLabels.includes(WOCS_PROGRAM_LABEL)) {
      toAdd.push(WOCS_PROGRAM_LABEL);
    }
    if (!currentLabels.includes(requestedLabel)) {
      toAdd.push(requestedLabel);
    }
    if (toAdd.length > 0) {
      await client.addLabels(issue.number, toAdd);
    }

    const verifiedPr = await client.getPullRequest(issue.number);
    const verifiedLabels = Array.isArray(verifiedPr.labels)
      ? verifiedPr.labels.map(labelNameOf)
      : [];
    const verifiedLevels = WOCS_LEVEL_LABELS.filter((l) =>
      verifiedLabels.includes(l)
    );

    if (
      !verifiedLabels.includes(WOCS_PROGRAM_LABEL) ||
      verifiedLevels.length !== 1 ||
      verifiedLevels[0] !== requestedLabel
    ) {
      throw new Error(
        `Label verification failed on PR #${issue.number}: found labels [${verifiedLabels.join(', ')}]`
      );
    }

    const reval = await revalidatePullRequestChecks({
      client,
      prNumber: issue.number,
      ref: verifiedPr.base?.ref || 'main',
      includeLabelCheck: true
    });
    for (const warn of reval.warnings) {
      console.warn(`::warning::${warn}`);
    }

    const revalNote = reval.policyDispatched
      ? ' Policy and WOCS label checks have been dispatched for revalidation.'
      : '';

    await client.createComment(
      issue.number,
      `Verified and applied \`${WOCS_PROGRAM_LABEL}\` and \`${requestedLabel}\` to PR #${issue.number} (linked issue #${primaryLinkedNumber}, authorized by @${commenter.login}).${revalNote}`
    );
    return {
      handled: true,
      action: 'level_applied',
      level: requestedLabel,
      linkedIssue: primaryLinkedNumber,
      policyDispatched: reval.policyDispatched,
      labelCheckDispatched: reval.labelCheckDispatched
    };
  }

  // Remaining commands are issue-only
  if (isPullRequest) {
    await client.createComment(
      issue.number,
      `@${commenter.login} \`/${command}\` is only supported on issues, not pull requests.`
    );
    return { handled: false, reason: `Issue command /${command} invoked on PR` };
  }

  // -------------------------------------------------------------------------
  // /claim (Autonomous contributor self-assignment with WOCS/non-WOCS handling)
  // -------------------------------------------------------------------------
  if (command === 'claim') {
    if (args.length > 0) {
      await client.createComment(
        issue.number,
        `@${commenter.login} \`/claim\` does not accept username arguments and can only assign you (\`@${commenter.login}\`). Comment \`/claim\` on its own line to self-assign.`
      );
      return { handled: false, reason: 'Invalid /claim arguments' };
    }

    const validatedClaimer = parseUsernameArg(commenter.login);
    if (!validatedClaimer) {
      return { handled: false, reason: 'Invalid commenter GitHub login' };
    }

    const freshIssue = await client.getIssue(issue.number);
    if (!freshIssue || freshIssue.pull_request) {
      return { handled: false, reason: 'Issue not found or is a pull request' };
    }

    if (freshIssue.state !== 'open') {
      await client.createComment(
        issue.number,
        `@${validatedClaimer} This issue is currently \`${freshIssue.state}\` and cannot be claimed.`
      );
      return { handled: false, reason: 'Issue is not open' };
    }

    if (freshIssue.locked) {
      await client.createComment(
        issue.number,
        `@${validatedClaimer} This issue is locked and cannot be claimed.`
      );
      return { handled: false, reason: 'Issue is locked' };
    }

    const issueLabelsLower = (freshIssue.labels || []).map((l) => labelNameOf(l).toLowerCase());
    const isWocsScoped =
      issueLabelsLower.includes(WOCS_PROGRAM_LABEL) ||
      issueLabelsLower.some((lbl) => WOCS_LEVEL_SET.has(lbl));

    const assignees = Array.isArray(freshIssue.assignees)
      ? freshIssue.assignees.map((a) => a.login)
      : [];

    if (assignees.length > 0) {
      const matchedCaller = assignees.find(
        (login) => login.toLowerCase() === validatedClaimer.toLowerCase()
      );
      if (!matchedCaller) {
        await client.createComment(
          issue.number,
          `@${validatedClaimer} This issue is already assigned to ${assignees.map((a) => `@${a}`).join(', ')}. Existing assignments are preserved and not overwritten.`
        );
        return {
          handled: false,
          action: 'claim_conflict_existing_assignee',
          reason: 'Issue already assigned'
        };
      }

      // Already assigned to caller: check if trusted confirmation exists; recover once if missing
      const existingComments = await listCommentsCompat(client, issue.number);
      if (hasTrustedClaimConfirmation(existingComments, matchedCaller, issue.number, isWocsScoped)) {
        await client.createComment(
          issue.number,
          `@${matchedCaller} You are already assigned to issue #${issue.number}.`
        );
        return {
          handled: false,
          action: 'claim_already_assigned',
          reason: 'Issue already assigned to caller'
        };
      }

      // Recover missing confirmation WITHOUT altering the existing assignment
      let recoveredBody = claimSuccessComment(matchedCaller, issue.number);
      if (isWocsScoped) {
        const botRecords = collectTrustedBotAssignmentRecords(existingComments, matchedCaller);
        let provenance = { verified: false, isAutomated: false };
        if (botRecords.length > 0 && typeof client.listIssueEvents === 'function') {
          try {
            const events = await client.listIssueEvents(issue.number);
            provenance = resolveActiveAssignmentProvenance({
              events,
              assignee: matchedCaller,
              metadataList: botRecords,
              maxCorrelationSkewMs: 120000,
              allowedActors: [TRUSTED_BOT_LOGIN, matchedCaller]
            });
          } catch {
            provenance = { verified: false, isAutomated: false };
          }
        }
        if (provenance.verified && provenance.isAutomated) {
          recoveredBody = wocsClaimSuccessComment(
            matchedCaller,
            issue.number,
            client.owner,
            client.repo,
            {
              assignedAt: provenance.authoritativeAssignedAt,
              expiresAt: provenance.authoritativeExpiresAt
            }
          );
        } else if (botRecords.length > 0) {
          botRecords.sort((a, b) => b.assignedAt.getTime() - a.assignedAt.getTime());
          recoveredBody = wocsClaimSuccessComment(
            matchedCaller,
            issue.number,
            client.owner,
            client.repo,
            {
              assignedAt: botRecords[0].assignedAt,
              expiresAt: botRecords[0].expiresAt
            }
          );
        }
      }

      await client.createComment(issue.number, recoveredBody);
      return {
        handled: true,
        action: 'claim_confirmation_recovered',
        assignee: matchedCaller
      };
    }

    if (isWocsScoped) {
      return handleWocsClaim({
        client,
        issue: freshIssue,
        commenterLogin: validatedClaimer,
        nowOverride: options.now
      });
    }

    // Non-WOCS maintenance issue claim (preserves lightweight assignment without WOCS restrictions)
    const outcome = await assignSingleContributorSafely({
      client,
      issueNumber: issue.number,
      targetUser: validatedClaimer
    });

    if (!outcome.ok) {
      if (outcome.reason === 'race_rolled_back') {
        await client.createComment(
          issue.number,
          `@${validatedClaimer} Concurrent assignment conflict detected on issue #${issue.number}. Preserved existing assignment (${outcome.remaining || 'none'}) without overwriting.`
        );
        return { handled: false, action: 'claim_rolled_back_race' };
      }

      await client.createComment(
        issue.number,
        `@${validatedClaimer} Could not verify automatic assignment on issue #${issue.number}. Please check issue permissions or contact a maintainer.`
      );
      return { handled: false, reason: 'Assignment verification failed' };
    }

    await client.createComment(
      issue.number,
      claimSuccessComment(outcome.assignedLogin, issue.number)
    );

    const reval = await revalidateLinkedPullRequestsForIssue({
      client,
      issueNumber: issue.number
    });
    for (const warn of reval.warnings) {
      console.warn(`::warning::${warn}`);
    }

    return {
      handled: true,
      action: 'claimed',
      assignee: outcome.assignedLogin,
      revalidatedPrs: reval.dispatchedPrNumbers
    };
  }

  // -------------------------------------------------------------------------
  // /unclaim (Contributor self-unassignment with voluntary-unclaim metadata)
  // -------------------------------------------------------------------------
  if (command === 'unclaim') {
    const freshIssue = await client.getIssue(issue.number);
    const assignees = Array.isArray(freshIssue.assignees)
      ? freshIssue.assignees.map((a) => a.login)
      : [];

    const callerAssigned = assignees.find(
      (login) => login.toLowerCase() === commenter.login.toLowerCase()
    );

    if (!callerAssigned) {
      await client.createComment(
        issue.number,
        `@${commenter.login} You are not currently assigned to this issue. No assignment was modified.`
      );
      return { handled: false, reason: 'Caller is not assigned' };
    }

    const issueLabelsLower = (freshIssue.labels || []).map((l) => labelNameOf(l).toLowerCase());
    const isWocsScoped =
      issueLabelsLower.includes(WOCS_PROGRAM_LABEL) ||
      issueLabelsLower.some((lbl) => WOCS_LEVEL_SET.has(lbl));

    let comments = [];
    if (typeof client.listIssueComments === 'function' || typeof client.listComments === 'function') {
      try {
        comments = await listCommentsCompat(client, issue.number);
      } catch (err) {
        console.warn(
          `Failed to inspect comments during /unclaim on #${issue.number}: ${err.message}`
        );
      }
    }

    const botRecords = collectTrustedBotAssignmentRecords(comments, callerAssigned);
    if (isWocsScoped || botRecords.length > 0) {
      let authoritativeAssignedAt = null;
      let authoritativeExpiresAt = null;

      if (botRecords.length > 0 && typeof client.listIssueEvents === 'function') {
        try {
          const events = await client.listIssueEvents(issue.number);
          const provenance = resolveActiveAssignmentProvenance({
            events,
            assignee: callerAssigned,
            metadataList: botRecords,
            maxCorrelationSkewMs: 120000,
            allowedActors: [TRUSTED_BOT_LOGIN, callerAssigned]
          });
          if (provenance.verified && provenance.isAutomated) {
            authoritativeAssignedAt = provenance.authoritativeAssignedAt;
            authoritativeExpiresAt = provenance.authoritativeExpiresAt;
          }
        } catch (evErr) {
          console.warn(
            `Failed to retrieve events during /unclaim on #${issue.number}: ${evErr.message}`
          );
        }
      }

      if (!authoritativeAssignedAt && botRecords.length > 0) {
        botRecords.sort((a, b) => b.assignedAt.getTime() - a.assignedAt.getTime());
        authoritativeAssignedAt = botRecords[0].assignedAt;
        authoritativeExpiresAt = botRecords[0].expiresAt;
      }

      const unclaimTimestamp = options.now ? new Date(options.now) : new Date();
      const unclaimMarker = formatVoluntaryUnclaimMetadata({
        issueNumber: issue.number,
        assignee: callerAssigned,
        assignedAt: authoritativeAssignedAt,
        expiresAt: authoritativeExpiresAt,
        requestedAt: unclaimTimestamp,
        operationId: `unclaim-${issue.number}-${callerAssigned}-${unclaimTimestamp.getTime()}`
      });

      try {
        await client.createComment(
          issue.number,
          `${unclaimMarker}\n<!-- voluntary unclaim intent for @${callerAssigned} -->`
        );
      } catch (markerErr) {
        await client.createComment(
          issue.number,
          `@${callerAssigned} Voluntary unclaim could not be initiated due to a GitHub API error (${markerErr.message}). Assignment preserved.`
        );
        return { handled: false, action: 'unclaim_failed_marker_error', reason: markerErr.message };
      }
    }

    await client.removeAssignees(issue.number, [callerAssigned]);
    const verifiedIssue = await client.getIssue(issue.number);
    const stillAssigned = (verifiedIssue.assignees || []).some(
      (a) => a.login.toLowerCase() === callerAssigned.toLowerCase()
    );

    if (stillAssigned) {
      throw new Error(
        `Failed to verify removal of @${callerAssigned} from issue #${issue.number}`
      );
    }

    const reval = await revalidateLinkedPullRequestsForIssue({
      client,
      issueNumber: issue.number
    });
    for (const warn of reval.warnings) {
      console.warn(`::warning::${warn}`);
    }

    await client.createComment(
      issue.number,
      `@${callerAssigned} has been unassigned from issue #${issue.number}.`
    );
    return {
      handled: true,
      action: 'unclaimed',
      user: callerAssigned,
      revalidatedPrs: reval.dispatchedPrNumbers
    };
  }

  // -------------------------------------------------------------------------
  // /assign @username (Maintainer / Mentor Only — manual assignments never auto-expire)
  // -------------------------------------------------------------------------
  if (command === 'assign') {
    const authorized = await isAuthorizedMaintainer(
      client,
      commenter.login,
      confirmedMentors
    );
    if (!authorized) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Only repository maintainers (write/maintain/admin) or confirmed mentors may run \`/assign\`. Contributors can comment \`/claim\` on an unassigned issue to self-assign automatically.`
      );
      return { handled: false, reason: 'Unauthorized /assign attempt' };
    }

    const targetUser = parseUsernameArg(args[0]);
    if (!targetUser) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Invalid or missing username. Usage: \`/assign @username\`.`
      );
      return { handled: false, reason: 'Invalid /assign username' };
    }

    const freshIssue = await client.getIssue(issue.number);
    if (freshIssue.state !== 'open') {
      await client.createComment(
        issue.number,
        `@${commenter.login} Cannot assign @${targetUser}: issue #${issue.number} is \`${freshIssue.state}\`.`
      );
      return { handled: false, reason: 'Issue not open' };
    }

    if (freshIssue.locked) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Cannot assign @${targetUser}: issue #${issue.number} is locked.`
      );
      return { handled: false, reason: 'Issue locked' };
    }

    const existingAssignees = Array.isArray(freshIssue.assignees)
      ? freshIssue.assignees.map((a) => a.login)
      : [];

    if (existingAssignees.length > 0) {
      const alreadyAssigned = existingAssignees.some(
        (login) => login.toLowerCase() === targetUser.toLowerCase()
      );
      await client.createComment(
        issue.number,
        alreadyAssigned
          ? `@${targetUser} is already assigned to issue #${issue.number}.`
          : `@${commenter.login} Issue #${issue.number} is already assigned to ${existingAssignees.map((a) => `@${a}`).join(', ')}. Existing human assignments are never overwritten automatically.`
      );
      return { handled: false, reason: 'Issue already has assignee' };
    }

    const outcome = await assignSingleContributorSafely({
      client,
      issueNumber: issue.number,
      targetUser
    });

    if (!outcome.ok) {
      if (outcome.reason === 'race_rolled_back') {
        await client.createComment(
          issue.number,
          `@${commenter.login} Concurrent assignment conflict detected on issue #${issue.number}. Safely rolled back automated assignment of @${targetUser}; preserved existing assignment (${outcome.remaining || 'none'}).`
        );
        return { handled: false, action: 'assign_rolled_back_race' };
      }

      await client.createComment(
        issue.number,
        `@${commenter.login} Could not verify assignment of @${targetUser} on issue #${issue.number}. Confirm that @${targetUser} is eligible to be assigned in this repository.`
      );
      return { handled: false, reason: 'Assignment verification failed' };
    }

    const reval = await revalidateLinkedPullRequestsForIssue({
      client,
      issueNumber: issue.number
    });
    for (const warn of reval.warnings) {
      console.warn(`::warning::${warn}`);
    }

    const intentMarker = buildAssignmentIntentMarker(outcome.assignedLogin);
    await client.createComment(
      issue.number,
      `${intentMarker}\nAssigned @${outcome.assignedLogin} to issue #${issue.number} (authorized by @${commenter.login}).`
    );
    return {
      handled: true,
      action: 'assigned',
      target: outcome.assignedLogin,
      revalidatedPrs: reval.dispatchedPrNumbers
    };
  }

  // -------------------------------------------------------------------------
  // /unassign @username (Maintainer / Mentor Only)
  // -------------------------------------------------------------------------
  if (command === 'unassign') {
    const authorized = await isAuthorizedMaintainer(
      client,
      commenter.login,
      confirmedMentors
    );
    if (!authorized) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Only repository maintainers (write/maintain/admin) or confirmed mentors may run \`/unassign\`.`
      );
      return { handled: false, reason: 'Unauthorized /unassign attempt' };
    }

    const targetUser = parseUsernameArg(args[0]);
    if (!targetUser) {
      await client.createComment(
        issue.number,
        `@${commenter.login} Invalid or missing username. Usage: \`/unassign @username\`.`
      );
      return { handled: false, reason: 'Invalid /unassign username' };
    }

    const freshIssue = await client.getIssue(issue.number);
    const existingAssignees = Array.isArray(freshIssue.assignees)
      ? freshIssue.assignees.map((a) => a.login)
      : [];

    const matchedLogin = existingAssignees.find(
      (login) => login.toLowerCase() === targetUser.toLowerCase()
    );

    if (!matchedLogin) {
      await client.createComment(
        issue.number,
        `@${commenter.login} @${targetUser} is not currently assigned to issue #${issue.number}.`
      );
      return { handled: false, reason: 'Target not assigned' };
    }

    await client.removeAssignees(issue.number, [matchedLogin]);
    const verifiedIssue = await client.getIssue(issue.number);
    const stillAssigned = (verifiedIssue.assignees || []).some(
      (a) => a.login.toLowerCase() === matchedLogin.toLowerCase()
    );

    if (stillAssigned) {
      throw new Error(
        `Failed to verify removal of @${matchedLogin} from issue #${issue.number}`
      );
    }

    const reval = await revalidateLinkedPullRequestsForIssue({
      client,
      issueNumber: issue.number
    });
    for (const warn of reval.warnings) {
      console.warn(`::warning::${warn}`);
    }

    await client.createComment(
      issue.number,
      `Unassigned @${matchedLogin} from issue #${issue.number} (authorized by @${commenter.login}).`
    );
    return {
      handled: true,
      action: 'unassigned',
      target: matchedLogin,
      revalidatedPrs: reval.dispatchedPrNumbers
    };
  }

  return { handled: false, reason: `Unhandled command: ${command}` };
}

// CLI entrypoint
if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('issue-command.mjs')) {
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
      const confirmedMentors = parseMentorAllowlist(process.env.CONFIRMED_MENTORS);
      const result = await handleIssueComment({
        client,
        event,
        confirmedMentors
      });
      console.log('Issue command result:', JSON.stringify(result));
    } catch (err) {
      console.error('Fatal error during issue command execution:', err);
      process.exit(1);
    }
  });
}
