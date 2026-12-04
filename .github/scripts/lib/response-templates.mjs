/**
 * Markdown response templates and machine-readable markers for EventBuddy GitHub automation.
 */

import {
  ASSIGNMENT_PR_WINDOW_HOURS,
  ASSIGNMENT_PR_WINDOW_MS,
  MARKERS,
  MAX_ACTIVE_WOCS_ISSUES,
  WHATSAPP_COMMUNITY_URL,
  formatAssignmentExpiredMetadata,
  formatAssignmentMetadata
} from './constants.mjs';

export function buildAssignmentIntentMarker(username) {
  return `${MARKERS.ASSIGNMENT_INTENT_PREFIX}${String(username || '').toLowerCase()} -->`;
}

export function buildClaimConfirmationMarker(username, issueNumber) {
  return `${MARKERS.CLAIM_CONFIRMATION_PREFIX}${issueNumber}:${String(username || '').toLowerCase()} -->`;
}

/**
 * Confirmation comment for non-WOCS issue claims (no automated 6-day expiry imposed).
 */
export function claimSuccessComment(username, issueNumber) {
  return `${buildClaimConfirmationMarker(username, issueNumber)}
✅ **Issue successfully assigned**

@${username}, you have been successfully assigned to issue #${issueNumber}.

Please review the issue requirements carefully and follow the repository's contribution guidelines while working on this task.

**Join the TGW Contributor Community**

Connect with other contributors and stay updated through our WhatsApp community:

[Join the WhatsApp Community](${WHATSAPP_COMMUNITY_URL})

Happy contributing!`;
}

/**
 * Confirmation comment for WOCS issue claims with authoritative 144-hour metadata and deadline.
 */
export function wocsClaimSuccessComment(username, issueNumber, owner, repo, options = {}) {
  const repoPath = owner && repo ? `${owner}/${repo}` : 'TGW-Innovators/EventBuddy-TGW';
  const assignedAt = options.assignedAt ? new Date(options.assignedAt) : new Date();
  const expiresAt = options.expiresAt
    ? new Date(options.expiresAt)
    : new Date(assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS);
  const wocsMeta = formatAssignmentMetadata({
    assignee: username,
    assignedAt,
    expiresAt,
    issueNumber
  });

  return `${wocsMeta}
${buildClaimConfirmationMarker(username, issueNumber)}
✅ **Issue successfully assigned**

@${username}, you have been successfully assigned to issue #${issueNumber}.

### ⏱️ WOCS Pull Request Deadline
For **Winter of Code Social (WOCS)** issues, you have **six days (${ASSIGNMENT_PR_WINDOW_HOURS} hours)** from assignment (\`expires_at: ${expiresAt.toISOString()}\`) to open a linked pull request referencing issue #${issueNumber} (e.g., \`Closes #${issueNumber}\`). If no qualifying pull request is submitted within this window, the automation will automatically release the assignment.

### 📋 Contribution Next Steps
Please review our [Contributing Guide](https://github.com/${repoPath}/blob/main/CONTRIBUTING.md), create a focused branch off \`main\`, and follow all testing and verification requirements.

### **Join the TGW Contributor Community**
Connect with other contributors and mentors through our WhatsApp community:

[Join the WhatsApp Community](${WHATSAPP_COMMUNITY_URL})

Happy contributing!`;
}

export function claimProcessingComment(username) {
  return `Hi @${username}, your claim request has been received. Assignment verification is in progress — please wait for final confirmation before beginning work.`;
}

export function claimAmbiguousWarningComment(username, issueNumber, details) {
  return `⚠️ Hi @${username}, your assignment to issue #${issueNumber} is pending maintainer verification.

**Status:** ${details || 'Assignment event provenance could not be verified automatically.'}

Please wait for a repository maintainer to verify your issue status before proceeding.`;
}

export function claimConfirmationFailedComment(username, issueNumber, errorMsg, options = {}) {
  if (options.verified) {
    return `Hi @${username}, automated assignment confirmation on issue #${issueNumber} failed (${errorMsg || 'API error'}). Your assignment has been safely rolled back and verified. Please try \`/claim\` again shortly.`;
  }

  const details = options.rollbackMessage ? `\n\n**Rollback status:** ${options.rollbackMessage}` : '';
  return `⚠️ Hi @${username}, automated assignment confirmation encountered an error on issue #${issueNumber} (${errorMsg || 'API error'}).

Automatic rollback could not be completed or verified.${details}

**Important:** Your assignment may still be active on GitHub. Retrying \`/claim\` will safely verify and recover your confirmation without re-assigning.`;
}

export function claimFailedComment(username, issueNumber, errorMsg) {
  return `Hi @${username}, assignment on issue #${issueNumber} could not be completed via GitHub API (${errorMsg || 'Unknown error'}). Please verify issue eligibility or try again shortly.`;
}

export function issueNotClaimableComment(reason, owner, repo) {
  const repoPath = owner && repo ? `${owner}/${repo}` : 'TGW-Innovators/EventBuddy-TGW';
  return `This issue cannot be claimed right now:

${reason}

Please consult [CONTRIBUTING.md](https://github.com/${repoPath}/blob/main/CONTRIBUTING.md) for assignment and WOCS eligibility guidelines.`;
}

export function maxWocsIssuesReachedComment(username, activeCount, maxLimit = MAX_ACTIVE_WOCS_ISSUES) {
  return `Hi @${username}, you currently have **${activeCount}** active open WOCS issue(s) assigned in this repository (maximum concurrent limit: **${maxLimit}**).

Please complete or \`/unclaim\` one of your existing WOCS assignments before claiming another WOCS issue.`;
}

export function assignmentExpiredComment(username, issueNumber, options = {}) {
  const marker = options.assignedAt
    ? formatAssignmentExpiredMetadata({
        issueNumber,
        assignee: username,
        assignedAt: options.assignedAt,
        expiresAt:
          options.expiresAt ||
          new Date(new Date(options.assignedAt).getTime() + ASSIGNMENT_PR_WINDOW_MS)
      })
    : MARKERS.ASSIGNMENT_EXPIRED_LEGACY;

  return `${marker}
Hi @${username},

The six-day (${ASSIGNMENT_PR_WINDOW_HOURS}-hour) pull request submission window for WOCS issue #${issueNumber} has expired.

Because no qualifying pull request linked to issue #${issueNumber} was submitted by the deadline, the automated assignment has been released so another contributor can pick up this task.

Feel free to claim another open issue with \`/claim\` when you are ready!`;
}

export function welcomeIssueComment(authorLogin, owner, repo) {
  const repoPath = `${owner}/${repo}`;
  return `${MARKERS.ISSUE_INTAKE}
Hi @${authorLogin}, thank you for opening this issue on **${repoPath}**!

### Contributor Getting Started
- Please review our [Contributing Guide](https://github.com/${repoPath}/blob/main/CONTRIBUTING.md) for local setup, branch naming, and testing expectations.
- Ready to work on an open, unassigned issue? Comment \`/claim\` on its own line to automatically assign yourself.
  - For **WOCS issues** (carrying \`wocs\` / \`level 1|2|3\`), issues must have \`wocs\` and one difficulty level, contributors may hold at most **${MAX_ACTIVE_WOCS_ISSUES}** active WOCS assignments concurrently, and a linked PR is expected within **6 days (144 hours)**.
- Comment \`/status\` to check the current assignment state, WOCS eligibility, and your active WOCS count, or \`/help\` for available commands.
- **Security Notice**: Never disclose security vulnerabilities in public issues. Follow [SECURITY.md](https://github.com/${repoPath}/blob/main/SECURITY.md) for private disclosure guidance.`;
}

export function welcomePullRequestComment(authorLogin, prNumber, owner, repo) {
  const repoPath = `${owner}/${repo}`;
  return `${MARKERS.PR_INTAKE}
### 👋 Welcome @${authorLogin || 'contributor'}!

Thank you for opening pull request **#${prNumber}** on **${repoPath}**!

#### Before Maintainer Review
- Please review our [Contributing Guide](https://github.com/${repoPath}/blob/main/CONTRIBUTING.md) for coding standards and workflow rules.
- Confirm your pull request targets the \`main\` branch.
- Link your assigned GitHub issue using a closing keyword (for example, \`Closes #<issue-number>\`) and ensure you are assigned to that issue (comment \`/claim\` on an unassigned issue to self-assign).
- Complete all required sections in the Pull Request Template (\`## Description\`, \`## Summary of Changes\` / \`## Implementation Details\`, and \`## Testing & Verification\`).

> **Note:** Issue labels, category labels, PR author assignment, maintainer review routing (once ready for review), policy checks, and CI summaries are handled automatically by repository workflows.`;
}

export function helpCommandComment() {
  return `### EventBuddy Issue & PR Commands

**Contributor Commands (Issues)**
- \`/claim\` — Automatically assign yourself to this issue (when open, unlocked, and unassigned; WOCS issues additionally require \`wocs\` + one level label, max ${MAX_ACTIVE_WOCS_ISSUES} concurrent WOCS issues, and a 6-day PR window).
- \`/unclaim\` — Remove your own assignment from this issue.
- \`/status\` — Display current issue state, assignees, labels, WOCS claim eligibility, and your active WOCS count.
- \`/help\` — Show this command reference.

**Maintainer / Mentor Commands**
- \`/assign @username\` — Assign an eligible contributor to this issue (maintainers/mentors only; manual assignments are exempt from 6-day auto-expiry).
- \`/unassign @username\` — Remove an assignee from this issue (maintainers/mentors only).
- \`/level 1\` | \`/level 2\` | \`/level 3\` — Apply \`wocs\` and the exact WOCS difficulty level on a **pull request** and trigger policy revalidation (maintainers/mentors only).

> **Note:** Commands must appear on their own standalone line (not inside code blocks or blockquotes).`;
}

export function statusCommandComment({
  issue,
  isPullRequest,
  requester,
  requesterActiveCount,
  requesterEligible = true,
  requesterBlockReason = ''
}) {
  const assignees = Array.isArray(issue.assignees)
    ? issue.assignees.map((a) => `@${a.login}`).join(', ')
    : '';
  const labels = Array.isArray(issue.labels)
    ? issue.labels.map((l) => `\`${typeof l === 'string' ? l : l.name}\``).join(', ')
    : '';

  const labelNames = Array.isArray(issue.labels)
    ? issue.labels.map((l) => (typeof l === 'string' ? l : l?.name || '').toLowerCase())
    : [];
  const hasWocs = labelNames.includes('wocs');
  const levels = ['level 1', 'level 2', 'level 3'].filter((lvl) => labelNames.includes(lvl));
  const isWocsScoped = hasWocs || levels.length > 0;

  let eligibility;
  if (isPullRequest) {
    eligibility = 'Pull requests are not claimable via `/claim`.';
  } else if (issue.state !== 'open') {
    eligibility = 'Closed — not open for assignment.';
  } else if (issue.locked) {
    eligibility = 'Locked — assignment disabled.';
  } else if (assignees) {
    eligibility = `Already assigned to ${assignees}.`;
  } else if (isWocsScoped && !hasWocs) {
    eligibility = 'Blocked — missing mandatory `wocs` label for WOCS claiming.';
  } else if (isWocsScoped && levels.length === 0) {
    eligibility = 'Blocked — WOCS issue is missing a difficulty label (`level 1`, `level 2`, or `level 3`).';
  } else if (isWocsScoped && levels.length > 1) {
    eligibility = `Blocked — conflicting WOCS difficulty labels (${levels.join(', ')}).`;
  } else {
    eligibility = 'Unassigned — contributors may comment `/claim` to self-assign automatically.';
  }

  let requesterLine = '';
  if (!isPullRequest && isWocsScoped && requester !== undefined && requesterActiveCount !== undefined) {
    requesterLine = requesterEligible
      ? `\n- **Your WOCS Claim Eligibility (@${requester})**: Eligible (${requesterActiveCount}/${MAX_ACTIVE_WOCS_ISSUES} active WOCS issues assigned)`
      : `\n- **Your WOCS Claim Eligibility (@${requester})**: Not eligible (${requesterBlockReason || `limit ${MAX_ACTIVE_WOCS_ISSUES} reached`})`;
  }

  return `### ${isPullRequest ? 'Pull Request' : 'Issue'} Status Summary

- **State**: \`${issue.state}\`${issue.locked ? ' (locked)' : ''}
- **Assignees**: ${assignees || '_None_'}
- **Labels**: ${labels || '_None_'}
- **Assignment Eligibility**: ${eligibility}${requesterLine}`;
}
