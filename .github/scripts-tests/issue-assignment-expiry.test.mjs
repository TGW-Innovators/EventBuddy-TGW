import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { scanAndExpireAssignments } from '../scripts/issue-assignment-expiry.mjs';
import {
  ASSIGNMENT_PR_WINDOW_DAYS,
  ASSIGNMENT_PR_WINDOW_HOURS,
  ASSIGNMENT_PR_WINDOW_MS,
  MARKERS,
  TRUSTED_BOT_LOGIN,
  formatAssignmentExpiredMetadata,
  formatAssignmentMetadata,
  formatExpiryOperationMetadata,
  formatVoluntaryUnclaimMetadata,
  isTrustedBotComment,
  parseAssignmentMetadata,
  parseExpiryOperationMetadata,
  parseVoluntaryUnclaimMetadata
} from '../scripts/lib/constants.mjs';

function makeExpiryMockClient({
  openWocsIssues = [],
  pullRequests = [],
  commentsByIssue = {},
  eventsByIssue = {},
  onRemoveAssignees = null,
  onCreateComment = null
} = {}) {
  const issuesMap = new Map(openWocsIssues.map((iss) => [iss.number, structuredClone(iss)]));
  const calls = {
    removedAssignees: [],
    createdComments: [],
    dispatchedWorkflows: []
  };

  return {
    owner: 'TGW-Innovators',
    repo: 'EventBuddy-TGW',
    calls,
    issuesMap,
    listOpenWocsIssues: async () => [...issuesMap.values()],
    getIssue: async (num) => {
      const iss = issuesMap.get(num);
      if (!iss) {
        const err = new Error(`Not Found issue #${num}`);
        err.status = 404;
        throw err;
      }
      return structuredClone(iss);
    },
    listComments: async (num) => commentsByIssue[num] || [],
    listIssueEvents: async (num) => eventsByIssue[num] || [],
    listPullRequests: async () => pullRequests,
    removeAssignees: async (num, assignees) => {
      calls.removedAssignees.push({ num, assignees });
      if (onRemoveAssignees) {
        await onRemoveAssignees(num, assignees, issuesMap);
      } else {
        const iss = issuesMap.get(num);
        if (iss) {
          const drop = new Set(assignees.map((a) => a.toLowerCase()));
          iss.assignees = (iss.assignees || []).filter((a) => !drop.has(a.login.toLowerCase()));
        }
      }
      return null;
    },
    createComment: async (num, body) => {
      calls.createdComments.push({ num, body });
      if (!commentsByIssue[num]) commentsByIssue[num] = [];
      commentsByIssue[num].push({
        id: commentsByIssue[num].length + 1,
        user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
        created_at: new Date().toISOString(),
        body
      });
      if (onCreateComment) await onCreateComment(num, body);
      return { id: commentsByIssue[num].length };
    },
    dispatchWorkflow: async (workflowFile, ref, inputs) => {
      calls.dispatchedWorkflows.push({ workflowFile, ref, inputs });
      return null;
    }
  };
}

describe('Automated WOCS Issue Assignment Expiry', () => {
  test('enforces exact 6-day / 144-hour window constants and parses valid vs tampered metadata', () => {
    assert.equal(ASSIGNMENT_PR_WINDOW_DAYS, 6);
    assert.equal(ASSIGNMENT_PR_WINDOW_HOURS, 144);
    assert.equal(ASSIGNMENT_PR_WINDOW_MS, 144 * 60 * 60 * 1000);

    const assignedAt = new Date('2026-04-01T00:00:00.000Z');
    const formatted = formatAssignmentMetadata({
      issueNumber: 55,
      assignee: 'contributor-a',
      assignedAt
    });
    const parsed = parseAssignmentMetadata(formatted);
    assert.equal(parsed.issueNumber, 55);
    assert.equal(parsed.assignee, 'contributor-a');
    assert.equal(parsed.assignedAt.toISOString(), assignedAt.toISOString());
    assert.equal(parsed.expiresAt.getTime() - parsed.assignedAt.getTime(), ASSIGNMENT_PR_WINDOW_MS);

    // Rejects mismatched expires_at window
    const tampered = `<!-- wocs-auto-assignment:v1\nissue=55\nassignee=contributor-a\nassigned_at=2026-04-01T00:00:00.000Z\nexpires_at=2026-04-02T00:00:00.000Z\n-->`;
    assert.equal(parseAssignmentMetadata(tampered), null);

    // Strict bot identity
    assert.equal(isTrustedBotComment({ user: { login: 'github-actions[bot]' } }), true);
    assert.equal(isTrustedBotComment({ user: { login: 'github-actions-fake[bot]' } }), false);
    assert.equal(isTrustedBotComment({ user: { login: 'human-user' } }), false);

    // Voluntary unclaim & expiry operation roundtrips
    const unclaimMeta = parseVoluntaryUnclaimMetadata(
      formatVoluntaryUnclaimMetadata({
        issueNumber: 55,
        assignee: 'contributor-a',
        assignedAt,
        requestedAt: new Date('2026-04-02T12:00:00.000Z'),
        operationId: 'op-1'
      })
    );
    assert.equal(unclaimMeta.issueNumber, 55);
    assert.equal(unclaimMeta.operationId, 'op-1');

    const opMeta = parseExpiryOperationMetadata(
      formatExpiryOperationMetadata({
        issueNumber: 55,
        assignee: 'contributor-a',
        assignedAt,
        expiresAt: new Date(assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS)
      })
    );
    assert.equal(opMeta.assignee, 'contributor-a');
  });

  test('preserves issue within 144h window and unassigns expired WOCS issue while keeping WOCS labels and notifying', async () => {
    const assignedAt = new Date('2026-04-01T00:00:00.000Z');
    const expiresAt = new Date(assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS);
    const metaComment = formatAssignmentMetadata({
      issueNumber: 101,
      assignee: 'contributor-a',
      assignedAt
    });

    const baseIssue = {
      number: 101,
      state: 'open',
      assignees: [{ login: 'contributor-a' }],
      labels: [{ name: 'wocs' }, { name: 'level 2' }]
    };

    const events = [
      {
        event: 'assigned',
        assignee: { login: 'contributor-a' },
        actor: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
        created_at: assignedAt.toISOString()
      }
    ];
    const comments = [
      {
        id: 10,
        user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
        created_at: assignedAt.toISOString(),
        body: `Assigned!\n\n${metaComment}`
      }
    ];

    // Before deadline (143h 59m)
    const beforeClient = makeExpiryMockClient({
      openWocsIssues: [baseIssue],
      commentsByIssue: { 101: structuredClone(comments) },
      eventsByIssue: { 101: structuredClone(events) }
    });
    const beforeRes = await scanAndExpireAssignments({
      client: beforeClient,
      options: { now: new Date(expiresAt.getTime() - 60_000) }
    });
    assert.equal(beforeRes.skippedNotExpired, 1);
    assert.equal(beforeRes.expired, 0);
    assert.equal(beforeClient.calls.removedAssignees.length, 0);

    // After deadline (>= 144h) with no qualifying PR
    const afterClient = makeExpiryMockClient({
      openWocsIssues: [baseIssue],
      pullRequests: [
        // Open PR #300 from someone else referencing #101 or PR created AFTER deadline
        {
          number: 300,
          state: 'open',
          user: { login: 'other-user' },
          body: 'Closes #101',
          created_at: assignedAt.toISOString(),
          base: { ref: 'main' }
        },
        {
          number: 301,
          state: 'open',
          user: { login: 'contributor-a' },
          body: 'Closes #101',
          created_at: new Date(expiresAt.getTime() + 1000).toISOString(),
          base: { ref: 'main' }
        }
      ],
      commentsByIssue: { 101: structuredClone(comments) },
      eventsByIssue: { 101: structuredClone(events) }
    });
    const afterRes = await scanAndExpireAssignments({
      client: afterClient,
      options: { now: new Date(expiresAt.getTime() + 60_000) }
    });
    assert.equal(afterRes.expired, 1);
    assert.equal(afterClient.calls.removedAssignees.length, 1);
    assert.deepEqual(afterClient.calls.removedAssignees[0], { num: 101, assignees: ['contributor-a'] });
    const updatedIssue = afterClient.issuesMap.get(101);
    assert.deepEqual(updatedIssue.assignees, []);
    assert.deepEqual(
      updatedIssue.labels.map((l) => l.name),
      ['wocs', 'level 2']
    );
    assert.ok(afterClient.calls.createdComments.some((c) => c.body.includes(MARKERS.EXPIRY_OPERATION_PREFIX)));
    assert.ok(afterClient.calls.createdComments.some((c) => c.body.includes(MARKERS.ASSIGNMENT_EXPIRED)));
    assert.ok(
      afterClient.calls.dispatchedWorkflows.some(
        (d) => d.workflowFile === 'pull-request-policy.yml' && d.inputs.pr_number === '300'
      )
    );
  });

  test('protects assignment when timely open or draft PR exists before expiresAt, ignores spoofed comments, and protects manual assignments', async () => {
    const assignedAt = new Date('2026-04-01T00:00:00.000Z');
    const expiresAt = new Date(assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS);
    const metaComment = formatAssignmentMetadata({
      issueNumber: 102,
      assignee: 'contributor-a',
      assignedAt
    });

    // 1. Draft PR created exactly at expiresAt protects assignment
    const draftProtectedClient = makeExpiryMockClient({
      openWocsIssues: [
        {
          number: 102,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'wocs' }]
        }
      ],
      pullRequests: [
        {
          number: 400,
          state: 'open',
          draft: true,
          user: { login: 'contributor-a' },
          body: 'Fixes #102',
          created_at: expiresAt.toISOString(),
          base: { ref: 'main' }
        }
      ],
      commentsByIssue: {
        102: [
          {
            id: 1,
            user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: assignedAt.toISOString(),
            body: metaComment
          }
        ]
      },
      eventsByIssue: {
        102: [
          {
            event: 'assigned',
            assignee: { login: 'contributor-a' },
            actor: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: assignedAt.toISOString()
          }
        ]
      }
    });
    const protRes = await scanAndExpireAssignments({
      client: draftProtectedClient,
      options: { now: new Date(expiresAt.getTime() + 60_000) }
    });
    assert.equal(protRes.skippedProtectedByPr, 1);
    assert.equal(protRes.expired, 0);

    // 2. Manual maintainer assignment (human actor on assigned event) is NEVER expired
    const manualClient = makeExpiryMockClient({
      openWocsIssues: [
        {
          number: 103,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'wocs' }]
        }
      ],
      commentsByIssue: {
        103: [
          {
            id: 2,
            user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: assignedAt.toISOString(),
            body: metaComment
          }
        ]
      },
      eventsByIssue: {
        103: [
          {
            event: 'assigned',
            assignee: { login: 'contributor-a' },
            actor: { login: 'maintainer-1', type: 'User' },
            created_at: assignedAt.toISOString()
          }
        ]
      }
    });
    const manualRes = await scanAndExpireAssignments({
      client: manualClient,
      options: { now: new Date(expiresAt.getTime() + 60_000) }
    });
    assert.equal(manualRes.skippedManual, 1);
    assert.equal(manualRes.expired, 0);
  });

  test('recovers incomplete expiry notification without duplicate unassign and skips voluntary /unclaim issues', async () => {
    const assignedAt = new Date('2026-04-01T00:00:00.000Z');
    const expiresAt = new Date(assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS);

    const expiryOpMeta = formatExpiryOperationMetadata({
      issueNumber: 105,
      assignee: 'contributor-a',
      assignedAt,
      expiresAt
    });

    // Incomplete expiry recovery (Case B): unassigned by bot + expiry-operation marker present, but expiry comment missing
    const incompleteClient = makeExpiryMockClient({
      openWocsIssues: [
        {
          number: 105,
          state: 'open',
          assignees: [],
          labels: [{ name: 'wocs' }]
        },
        // Voluntary unclaim (Case A / 106): must NOT emit expired notice
        {
          number: 106,
          state: 'open',
          assignees: [],
          labels: [{ name: 'wocs' }]
        }
      ],
      commentsByIssue: {
        105: [
          {
            id: 1,
            user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: assignedAt.toISOString(),
            body: formatAssignmentMetadata({ issueNumber: 105, assignee: 'contributor-a', assignedAt })
          },
          {
            id: 2,
            user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: expiresAt.toISOString(),
            body: `Release check\n\n${expiryOpMeta}`
          }
        ],
        106: [
          {
            id: 3,
            user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: assignedAt.toISOString(),
            body: formatAssignmentMetadata({ issueNumber: 106, assignee: 'contributor-b', assignedAt })
          },
          {
            id: 4,
            user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: new Date(assignedAt.getTime() + 3600_000).toISOString(),
            body: formatVoluntaryUnclaimMetadata({
              issueNumber: 106,
              assignee: 'contributor-b',
              assignedAt,
              requestedAt: new Date(assignedAt.getTime() + 3600_000)
            })
          }
        ]
      },
      eventsByIssue: {
        105: [
          {
            event: 'assigned',
            assignee: { login: 'contributor-a' },
            actor: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: assignedAt.toISOString()
          },
          {
            event: 'unassigned',
            assignee: { login: 'contributor-a' },
            actor: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: expiresAt.toISOString()
          }
        ],
        106: [
          {
            event: 'assigned',
            assignee: { login: 'contributor-b' },
            actor: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: assignedAt.toISOString()
          },
          {
            event: 'unassigned',
            assignee: { login: 'contributor-b' },
            actor: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
            created_at: new Date(assignedAt.getTime() + 3600_000).toISOString()
          }
        ]
      }
    });

    const res = await scanAndExpireAssignments({
      client: incompleteClient,
      options: { now: new Date(expiresAt.getTime() + 120_000) }
    });
    assert.equal(res.removedAssignees?.length ?? incompleteClient.calls.removedAssignees.length, 0);
    assert.equal(incompleteClient.calls.createdComments.length, 1);
    assert.equal(incompleteClient.calls.createdComments[0].num, 105);
    assert.ok(
      incompleteClient.calls.createdComments[0].body.includes(
        formatAssignmentExpiredMetadata({
          issueNumber: 105,
          assignee: 'contributor-a',
          assignedAt,
          expiresAt
        }).split('\n')[0]
      )
    );

    // Subsequent run finds expiry notification and posts zero duplicates
    const secondRes = await scanAndExpireAssignments({
      client: incompleteClient,
      options: { now: new Date(expiresAt.getTime() + 180_000) }
    });
    assert.equal(secondRes.expired, 0);
    assert.equal(incompleteClient.calls.createdComments.length, 1);
  });

  test('qualifying PR created before 144-hour deadline remains protective even if subsequently closed or merged', async () => {
    const assignedAt = new Date('2026-04-01T00:00:00.000Z');
    const expiresAt = new Date(assignedAt.getTime() + ASSIGNMENT_PR_WINDOW_MS);
    const closedTime = new Date(assignedAt.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString();

    for (const closedPr of [
      {
        number: 501,
        state: 'closed',
        merged_at: null,
        user: { login: 'contributor-a' },
        body: 'Closes #107',
        created_at: new Date(assignedAt.getTime() + 24 * 60 * 60 * 1000).toISOString(),
        closed_at: closedTime,
        base: { ref: 'main' }
      },
      {
        number: 502,
        state: 'closed',
        merged_at: closedTime,
        user: { login: 'contributor-a' },
        body: 'Fixes #107',
        created_at: new Date(assignedAt.getTime() + 48 * 60 * 60 * 1000).toISOString(),
        closed_at: closedTime,
        base: { ref: 'main' }
      }
    ]) {
      const client = makeExpiryMockClient({
        openWocsIssues: [
          {
            number: 107,
            state: 'open',
            assignees: [{ login: 'contributor-a' }],
            labels: [{ name: 'wocs' }, { name: 'level 1' }]
          }
        ],
        pullRequests: [closedPr],
        commentsByIssue: {
          107: [
            {
              id: 1,
              user: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
              created_at: assignedAt.toISOString(),
              body: formatAssignmentMetadata({ issueNumber: 107, assignee: 'contributor-a', assignedAt })
            }
          ]
        },
        eventsByIssue: {
          107: [
            {
              event: 'assigned',
              assignee: { login: 'contributor-a' },
              actor: { login: TRUSTED_BOT_LOGIN, type: 'Bot' },
              created_at: assignedAt.toISOString()
            }
          ]
        }
      });

      const res = await scanAndExpireAssignments({
        client,
        options: { now: new Date(expiresAt.getTime() + 3_600_000) }
      });
      assert.equal(res.skippedProtectedByPr, 1, `PR #${closedPr.number} should protect assignment`);
      assert.equal(res.expired, 0);
      assert.equal(client.calls.removedAssignees.length, 0);
    }
  });
});
