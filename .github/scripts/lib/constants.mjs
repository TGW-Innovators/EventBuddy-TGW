/**
 * Shared constants and provenance resolvers for EventBuddy GitHub automation.
 */

export const WOCS_PROGRAM_LABEL = 'wocs';

export const WOCS_LEVEL_LABELS = ['level 1', 'level 2', 'level 3'];

export const MAX_ACTIVE_WOCS_ISSUES = 3;

export const ASSIGNMENT_PR_WINDOW_DAYS = 6;
export const ASSIGNMENT_PR_WINDOW_HOURS = ASSIGNMENT_PR_WINDOW_DAYS * 24; // 144 hours
export const ASSIGNMENT_PR_WINDOW_MS = ASSIGNMENT_PR_WINDOW_HOURS * 60 * 60 * 1000;

export const TRUSTED_BOT_LOGIN = 'github-actions[bot]';

export const KNOWN_COMMANDS = [
  'claim',
  'assign',
  'unclaim',
  'unassign',
  'help',
  'status',
  'level'
];

export const MAINTAINER_PERMISSION_LEVELS = new Set(['admin', 'maintain', 'write']);

export const WHATSAPP_COMMUNITY_URL =
  'https://chat.whatsapp.com/EOcRYsgCbOw6ivxJKizcGR?s=cl&p=a&iam=2';

export const MARKERS = {
  ISSUE_INTAKE: '<!-- eventbuddy:issue-intake:v1 -->',
  PR_INTAKE: '<!-- eventbuddy:pr-intake:v1 -->',
  PR_CI_SUMMARY: '<!-- eventbuddy:pr-ci-summary:v1 -->',
  PR_WELCOME: '<!-- eventbuddy:pr-welcome:v1 -->',
  CLAIM_CONFIRMATION_PREFIX: '<!-- eventbuddy:claim-confirmed:',
  ASSIGNMENT_INTENT_PREFIX: '<!-- eventbuddy:assignment-intent:',
  AUTO_ASSIGNMENT_V1_PREFIX: '<!-- wocs-auto-assignment:v1',
  ASSIGNMENT_EXPIRED: '<!-- wocs-assignment-expired:v1',
  ASSIGNMENT_EXPIRED_LEGACY: '<!-- wocs-assignment-expired:v1 -->',
  EXPIRY_OPERATION_PREFIX: '<!-- wocs-expiry-operation:v1',
  WOCS_ASSIGNMENT_INTENT_PREFIX: '<!-- wocs-assignment-intent:v1',
  VOLUNTARY_UNCLAIM_PREFIX: '<!-- wocs-voluntary-unclaim:v1'
};

/**
 * Strictly verifies that a comment was authored by the trusted GitHub Actions bot identity.
 */
export function isTrustedBotComment(comment) {
  if (!comment || typeof comment !== 'object') {
    return false;
  }
  return comment.user?.login === TRUSTED_BOT_LOGIN;
}

/**
 * Strictly verifies that an event or commit actor is the trusted GitHub Actions bot.
 */
export function isTrustedBotActor(actor) {
  if (!actor || typeof actor !== 'object') {
    return false;
  }
  return actor.login === TRUSTED_BOT_LOGIN;
}

/**
 * Exact job names configured in .github/workflows/ci.yml.
 * Every expected job must exist, appear once, with no unexpected extra jobs,
 * and conclude with "success" (alongside workflow_run conclusion === "success").
 */
export const EXPECTED_CI_JOBS = [
  'Backend Tests & Quality Checks (Node 22.x)',
  'Backend Tests & Quality Checks (Node 24.x)',
  'Frontend Build & Tests (Node 22.x)',
  'Frontend Build & Tests (Node 24.x)',
  'Automation & Workflow Validation'
];

export const PR_REQUIRED_SECTION_GROUPS = [
  {
    label: 'Description',
    headings: ['## description']
  },
  {
    label: 'Implementation / Changes Summary',
    headings: ['## summary of changes', '## implementation details']
  },
  {
    label: 'Testing & Verification',
    headings: ['## testing & verification']
  }
];

/**
 * Resolves assignment event provenance for an actively assigned contributor.
 * Evaluates chronological issue events to distinguish trusted automated assignments
 * from manual maintainer assignments.
 */
export function resolveActiveAssignmentProvenance({
  events,
  assignee,
  metadataList = [],
  maxCorrelationSkewMs = 120000,
  allowedActors = [TRUSTED_BOT_LOGIN]
}) {
  if (!Array.isArray(events) || events.length === 0) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'missing_events' };
  }

  const targetLower = String(assignee || '').toLowerCase();
  const relevantEvents = events.filter(
    (e) =>
      e &&
      e.assignee?.login?.toLowerCase() === targetLower &&
      (e.event === 'assigned' || e.event === 'unassigned')
  );

  if (relevantEvents.length === 0) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'no_assignee_events' };
  }

  if (relevantEvents.some((e) => !e.created_at || isNaN(new Date(e.created_at).getTime()))) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'invalid_event_timestamps' };
  }

  relevantEvents.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  const latestEvent = relevantEvents[relevantEvents.length - 1];

  if (latestEvent.event !== 'assigned') {
    return { verified: false, isAutomated: false, isManual: false, reason: 'latest_event_is_unassigned' };
  }

  if (!latestEvent.actor) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'missing_actor_information' };
  }

  const allowedLower = Array.isArray(allowedActors)
    ? allowedActors.map((a) => String(a || '').toLowerCase())
    : [];
  const isAllowedActor =
    isTrustedBotActor(latestEvent.actor) ||
    allowedLower.includes(String(latestEvent.actor?.login || '').toLowerCase());

  if (!isAllowedActor) {
    return {
      verified: true,
      isAutomated: false,
      isManual: true,
      reason: 'human_assigned',
      event: latestEvent
    };
  }

  const eventTime = new Date(latestEvent.created_at).getTime();
  let matchingMetadata = null;

  if (Array.isArray(metadataList) && metadataList.length > 0) {
    const candidates = metadataList.filter((m) => {
      if (!m || String(m.assignee || '').toLowerCase() !== targetLower) return false;
      const metaTime =
        m.assignedAt instanceof Date
          ? m.assignedAt.getTime()
          : new Date(m.assignedAt).getTime();
      return Math.abs(eventTime - metaTime) <= maxCorrelationSkewMs;
    });

    if (candidates.length === 1) {
      matchingMetadata = candidates[0];
    } else if (candidates.length > 1) {
      candidates.sort((a, b) => {
        const diffA = Math.abs(eventTime - new Date(a.assignedAt).getTime());
        const diffB = Math.abs(eventTime - new Date(b.assignedAt).getTime());
        return diffA - diffB;
      });
      matchingMetadata = candidates[0];
    }
  }

  if (!matchingMetadata) {
    return {
      verified: false,
      isAutomated: false,
      isManual: false,
      reason: 'no_matching_metadata',
      event: latestEvent
    };
  }

  const authoritativeAssignedAt = new Date(latestEvent.created_at);
  const authoritativeExpiresAt = new Date(authoritativeAssignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS);

  return {
    verified: true,
    isAutomated: true,
    isManual: false,
    event: latestEvent,
    metadata: matchingMetadata,
    authoritativeAssignedAt,
    authoritativeExpiresAt
  };
}

/**
 * Resolves assignment and unassignment event provenance for a pending expiry operation.
 */
export function resolveExpiryOperationProvenance({
  events,
  assignee,
  operationMetadata,
  maxCorrelationSkewMs = 120000,
  allowedActors = [TRUSTED_BOT_LOGIN]
}) {
  if (!Array.isArray(events) || events.length === 0) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'missing_events' };
  }

  if (!operationMetadata || !operationMetadata.assignedAt) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'invalid_operation_metadata' };
  }

  const targetLower = String(assignee || '').toLowerCase();
  const targetAssignedTime =
    operationMetadata.assignedAt instanceof Date
      ? operationMetadata.assignedAt.getTime()
      : new Date(operationMetadata.assignedAt).getTime();

  const allowedLower = Array.isArray(allowedActors)
    ? allowedActors.map((a) => String(a || '').toLowerCase())
    : [];
  const isAllowedAssignActor = (actor) =>
    isTrustedBotActor(actor) ||
    allowedLower.includes(String(actor?.login || '').toLowerCase());

  const botAssignEvents = events.filter(
    (e) =>
      e &&
      e.event === 'assigned' &&
      e.assignee?.login?.toLowerCase() === targetLower &&
      isAllowedAssignActor(e.actor) &&
      Math.abs(new Date(e.created_at).getTime() - targetAssignedTime) <= maxCorrelationSkewMs
  );

  if (botAssignEvents.length === 0) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'no_matching_bot_assign_event' };
  }

  if (botAssignEvents.length > 1) {
    const diffs = botAssignEvents.map((e) =>
      Math.abs(new Date(e.created_at).getTime() - targetAssignedTime)
    );
    const minDiff = Math.min(...diffs);
    const closeCandidates = botAssignEvents.filter(
      (e) => Math.abs(new Date(e.created_at).getTime() - targetAssignedTime) === minDiff
    );
    if (closeCandidates.length > 1) {
      return { verified: false, isAutomated: false, isManual: false, reason: 'ambiguous_assignment_events' };
    }
  }

  botAssignEvents.sort(
    (a, b) =>
      Math.abs(new Date(a.created_at).getTime() - targetAssignedTime) -
      Math.abs(new Date(b.created_at).getTime() - targetAssignedTime)
  );
  const assignEvent = botAssignEvents[0];
  const authoritativeAssignedAt = new Date(assignEvent.created_at);
  const authoritativeExpiresAt = new Date(authoritativeAssignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS);
  const assignEventTime = authoritativeAssignedAt.getTime();

  const allAssignEvents = events.filter((e) => e && e.event === 'assigned');
  const subsequentAssignEvents = allAssignEvents.filter(
    (e) => new Date(e.created_at).getTime() > assignEventTime
  );
  subsequentAssignEvents.sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
  const nextAssignTime =
    subsequentAssignEvents.length > 0
      ? new Date(subsequentAssignEvents[0].created_at).getTime()
      : Infinity;

  const unassignEvents = events.filter(
    (e) =>
      e &&
      e.event === 'unassigned' &&
      e.assignee?.login?.toLowerCase() === targetLower &&
      new Date(e.created_at).getTime() >= assignEventTime &&
      new Date(e.created_at).getTime() < nextAssignTime
  );

  if (unassignEvents.length === 0) {
    return { verified: false, isAutomated: false, isManual: false, reason: 'no_unassigned_event' };
  }

  unassignEvents.sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
  const relevantUnassignEvent = unassignEvents[unassignEvents.length - 1];

  if (!relevantUnassignEvent.actor) {
    return {
      verified: false,
      isAutomated: false,
      isManual: false,
      reason: 'missing_actor_information',
      assignEvent,
      unassignEvent: relevantUnassignEvent
    };
  }

  if (!isTrustedBotActor(relevantUnassignEvent.actor)) {
    return {
      verified: true,
      isAutomated: false,
      isManual: true,
      reason: 'human_unassigned',
      assignEvent,
      unassignEvent: relevantUnassignEvent
    };
  }

  return {
    verified: true,
    isAutomated: true,
    isManual: false,
    assignEvent,
    unassignEvent: relevantUnassignEvent,
    authoritativeAssignedAt,
    authoritativeExpiresAt
  };
}

export function formatAssignmentMetadata({ assignee, assignedAt, expiresAt, issueNumber }) {
  const assignedDate = assignedAt instanceof Date ? assignedAt : new Date(assignedAt);
  const expiresDate = expiresAt
    ? expiresAt instanceof Date
      ? expiresAt
      : new Date(expiresAt)
    : new Date(assignedDate.getTime() + ASSIGNMENT_PR_WINDOW_MS);
  const issueLine = issueNumber ? `issue=${issueNumber}\n` : '';
  return `<!-- wocs-auto-assignment:v1\n${issueLine}assignee=${assignee}\nassigned_at=${assignedDate.toISOString()}\nexpires_at=${expiresDate.toISOString()}\n-->`;
}

export function parseAssignmentMetadata(commentBody) {
  if (!commentBody || typeof commentBody !== 'string') {
    return null;
  }

  const match = commentBody.match(
    /<!--\s*wocs-auto-assignment:v1\s*\r?\n(?:issue=(\d+)\r?\n)?assignee=([^\r\n]+)\r?\nassigned_at=([^\r\n]+)\r?\nexpires_at=([^\r\n]+)\s*\r?\n-->/i
  );
  if (!match) {
    return null;
  }

  const issueNumber = match[1] ? parseInt(match[1].trim(), 10) : undefined;
  const assignee = match[2].trim();
  const assignedAt = new Date(match[3].trim());
  const expiresAt = new Date(match[4].trim());

  if (
    !assignee ||
    isNaN(assignedAt.getTime()) ||
    isNaN(expiresAt.getTime()) ||
    assignedAt.getTime() <= 0
  ) {
    return null;
  }

  if (expiresAt.getTime() !== assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS) {
    return null;
  }

  return {
    version: 'v1',
    assignee,
    assignedAt,
    expiresAt,
    ...(issueNumber !== undefined && !isNaN(issueNumber) ? { issueNumber } : {})
  };
}

export function formatAssignmentIntentMetadata({ issueNumber, assignee, assignedAt, expiresAt }) {
  const assignedDate = assignedAt instanceof Date ? assignedAt : new Date(assignedAt);
  const expiresDate = expiresAt
    ? expiresAt instanceof Date
      ? expiresAt
      : new Date(expiresAt)
    : new Date(assignedDate.getTime() + ASSIGNMENT_PR_WINDOW_MS);
  return `<!-- wocs-assignment-intent:v1\nissue=${issueNumber}\nassignee=${assignee}\nassigned_at=${assignedDate.toISOString()}\nexpires_at=${expiresDate.toISOString()}\n-->`;
}

export function parseAssignmentIntentMetadata(commentBody) {
  if (!commentBody || typeof commentBody !== 'string') {
    return null;
  }

  const match = commentBody.match(
    /<!--\s*wocs-assignment-intent:v1\s*\r?\nissue=(\d+)\r?\nassignee=([^\r\n]+)\r?\nassigned_at=([^\r\n]+)\r?\nexpires_at=([^\r\n]+)\s*\r?\n-->/i
  );
  if (!match) {
    return null;
  }

  const issueNumber = parseInt(match[1].trim(), 10);
  const assignee = match[2].trim();
  const assignedAt = new Date(match[3].trim());
  const expiresAt = new Date(match[4].trim());

  if (
    isNaN(issueNumber) ||
    !assignee ||
    isNaN(assignedAt.getTime()) ||
    isNaN(expiresAt.getTime()) ||
    assignedAt.getTime() <= 0
  ) {
    return null;
  }

  if (expiresAt.getTime() !== assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS) {
    return null;
  }

  return {
    version: 'v1',
    issueNumber,
    assignee,
    assignedAt,
    expiresAt
  };
}

export function formatExpiryOperationMetadata({ issueNumber, assignee, assignedAt, expiresAt }) {
  const assignedDate = assignedAt instanceof Date ? assignedAt : new Date(assignedAt);
  const expiresDate = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  return `<!-- wocs-expiry-operation:v1\nissue=${issueNumber}\nassignee=${assignee}\nassigned_at=${assignedDate.toISOString()}\nexpires_at=${expiresDate.toISOString()}\n-->`;
}

export function parseExpiryOperationMetadata(commentBody) {
  if (!commentBody || typeof commentBody !== 'string') {
    return null;
  }

  const match = commentBody.match(
    /<!--\s*wocs-expiry-operation:v1\s*\r?\nissue=(\d+)\r?\nassignee=([^\r\n]+)\r?\nassigned_at=([^\r\n]+)\r?\nexpires_at=([^\r\n]+)\s*\r?\n-->/i
  );
  if (!match) {
    return null;
  }

  const issueNumber = parseInt(match[1].trim(), 10);
  const assignee = match[2].trim();
  const assignedAt = new Date(match[3].trim());
  const expiresAt = new Date(match[4].trim());

  if (
    isNaN(issueNumber) ||
    !assignee ||
    isNaN(assignedAt.getTime()) ||
    isNaN(expiresAt.getTime()) ||
    assignedAt.getTime() <= 0
  ) {
    return null;
  }

  return {
    version: 'v1',
    issueNumber,
    assignee,
    assignedAt,
    expiresAt
  };
}

export function formatVoluntaryUnclaimMetadata({
  issueNumber,
  assignee,
  assignedAt,
  expiresAt,
  requestedAt,
  operationId
}) {
  const reqDate = requestedAt instanceof Date ? requestedAt : new Date(requestedAt || Date.now());
  const lines = [
    '<!-- wocs-voluntary-unclaim:v1',
    `issue=${issueNumber}`,
    `assignee=${assignee}`
  ];
  if (assignedAt) {
    const aDate = assignedAt instanceof Date ? assignedAt : new Date(assignedAt);
    if (!isNaN(aDate.getTime())) {
      lines.push(`assigned_at=${aDate.toISOString()}`);
    }
  }
  if (expiresAt) {
    const eDate = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
    if (!isNaN(eDate.getTime())) {
      lines.push(`expires_at=${eDate.toISOString()}`);
    }
  }
  lines.push(`requested_at=${reqDate.toISOString()}`);
  if (operationId) {
    lines.push(`operation_id=${operationId}`);
  }
  lines.push('-->');
  return lines.join('\n');
}

export function parseVoluntaryUnclaimMetadata(commentBody) {
  if (!commentBody || typeof commentBody !== 'string') {
    return null;
  }

  const match = commentBody.match(
    /<!--\s*wocs-voluntary-unclaim:v1\s*\r?\n([\s\S]*?)\s*\r?\n-->/i
  );
  if (!match) {
    return null;
  }

  const lines = match[1].split(/\r?\n/);
  const data = {};
  for (const line of lines) {
    const [k, ...v] = line.split('=');
    if (k && v.length > 0) {
      data[k.trim()] = v.join('=').trim();
    }
  }

  const issueNumber = data.issue ? parseInt(data.issue, 10) : NaN;
  const assignee = data.assignee;
  const assignedAt = data.assigned_at ? new Date(data.assigned_at) : null;
  const expiresAt = data.expires_at ? new Date(data.expires_at) : null;
  const requestedAt = data.requested_at ? new Date(data.requested_at) : null;

  if (isNaN(issueNumber) || !assignee) {
    return null;
  }

  return {
    version: 'v1',
    issueNumber,
    assignee,
    assignedAt: assignedAt && !isNaN(assignedAt.getTime()) ? assignedAt : null,
    expiresAt: expiresAt && !isNaN(expiresAt.getTime()) ? expiresAt : null,
    requestedAt: requestedAt && !isNaN(requestedAt.getTime()) ? requestedAt : null,
    operationId: data.operation_id || null
  };
}

export function formatAssignmentExpiredMetadata({ issueNumber, assignee, assignedAt, expiresAt }) {
  const assignedDate = assignedAt instanceof Date ? assignedAt : new Date(assignedAt);
  const expiresDate = expiresAt
    ? expiresAt instanceof Date
      ? expiresAt
      : new Date(expiresAt)
    : new Date(assignedDate.getTime() + ASSIGNMENT_PR_WINDOW_MS);
  return `<!-- wocs-assignment-expired:v1\nissue=${issueNumber}\nassignee=${assignee}\nassigned_at=${assignedDate.toISOString()}\nexpires_at=${expiresDate.toISOString()}\n-->`;
}

export function parseAssignmentExpiredMetadata(commentBody) {
  if (!commentBody || typeof commentBody !== 'string') {
    return null;
  }

  const match = commentBody.match(
    /<!--\s*wocs-assignment-expired:v1\s*\r?\nissue=(\d+)\r?\nassignee=([^\r\n]+)\r?\nassigned_at=([^\r\n]+)\r?\nexpires_at=([^\r\n]+)\s*\r?\n-->/i
  );
  if (!match) {
    return null;
  }

  const issueNumber = parseInt(match[1].trim(), 10);
  const assignee = match[2].trim();
  const assignedAt = new Date(match[3].trim());
  const expiresAt = new Date(match[4].trim());

  if (
    isNaN(issueNumber) ||
    !assignee ||
    isNaN(assignedAt.getTime()) ||
    isNaN(expiresAt.getTime()) ||
    assignedAt.getTime() <= 0
  ) {
    return null;
  }

  return {
    version: 'v1',
    issueNumber,
    assignee,
    assignedAt,
    expiresAt
  };
}

export function hasAssignmentExpiredNotification(comments, { issueNumber, assignee, assignedAt }) {
  if (!Array.isArray(comments) || !assignee || !assignedAt) {
    return false;
  }

  const targetLower = String(assignee).toLowerCase();
  const targetAssignedTime = new Date(assignedAt).getTime();

  return comments.some((c) => {
    if (!isTrustedBotComment(c) || !c.body) {
      return false;
    }

    const meta = parseAssignmentExpiredMetadata(c.body);
    if (meta) {
      const matchAssignee = String(meta.assignee || '').toLowerCase() === targetLower;
      const matchIssue = !meta.issueNumber || meta.issueNumber === issueNumber;
      const matchTime = Math.abs(meta.assignedAt.getTime() - targetAssignedTime) < 2000;
      return matchAssignee && matchIssue && matchTime;
    }

    if (c.body.includes(MARKERS.ASSIGNMENT_EXPIRED_LEGACY) && !c.body.includes('assignee=')) {
      const commentTime = c.created_at ? new Date(c.created_at).getTime() : 0;
      return commentTime >= targetAssignedTime;
    }

    return false;
  });
}
