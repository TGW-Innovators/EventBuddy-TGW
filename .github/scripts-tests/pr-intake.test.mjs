import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePullRequestIntake } from '../scripts/pr-intake.mjs';
import { MARKERS } from '../scripts/lib/constants.mjs';

function makePrIntakeClient({
  pr,
  comments = [],
  reviews = [],
  failOnComment = false,
  failOnListComments = false,
  failOnAssign = false,
  skipAssignEffect = false,
  failOnReviewer = false,
  skipReviewerEffect = false
} = {}) {
  const state = {
    pr: {
      number: 42,
      state: 'open',
      draft: false,
      base: { ref: 'main' },
      user: { login: 'wocs-dev', type: 'User' },
      head: { sha: 'deadbeef1234' },
      assignees: [],
      requested_reviewers: [],
      ...pr
    },
    comments: [...comments],
    reviews: [...reviews],
    calls: {
      createComment: 0,
      addAssignees: 0,
      removeAssignees: 0,
      requestReviewers: 0
    }
  };

  return {
    owner: 'TGW-Innovators',
    repo: 'EventBuddy-TGW',
    state,
    listPullRequests: async () => [state.pr],
    getPullRequest: async () => state.pr,
    listPullRequestReviews: async () => state.reviews,
    listComments: async () => {
      if (failOnListComments) {
        throw new Error('GitHub API GET /issues/42/comments failed with HTTP 500');
      }
      return state.comments;
    },
    createComment: async (_prNum, body) => {
      if (failOnComment) {
        const err = new Error('GitHub API POST /issues/42/comments failed with HTTP 403: Resource not accessible by integration');
        err.status = 403;
        throw err;
      }
      state.calls.createComment += 1;
      const doc = {
        id: 900 + state.comments.length,
        body,
        user: { login: 'github-actions[bot]', type: 'Bot' }
      };
      state.comments.push(doc);
      return doc;
    },
    addAssignees: async (_prNum, assignees) => {
      if (failOnAssign) {
        const err = new Error('GitHub API POST /issues/42/assignees failed with HTTP 403: Resource not accessible by integration');
        err.status = 403;
        throw err;
      }
      state.calls.addAssignees += 1;
      if (!skipAssignEffect) {
        for (const login of assignees) {
          if (!state.pr.assignees.some((a) => a.login.toLowerCase() === login.toLowerCase())) {
            state.pr.assignees.push({ login });
          }
        }
      }
      return state.pr;
    },
    removeAssignees: async () => {
      state.calls.removeAssignees += 1;
      return state.pr;
    },
    requestReviewers: async (_prNum, reviewers) => {
      if (failOnReviewer) {
        const err = new Error('GitHub API POST /pulls/42/requested_reviewers failed with HTTP 403: Resource not accessible by integration');
        err.status = 403;
        throw err;
      }
      state.calls.requestReviewers += 1;
      if (!skipReviewerEffect) {
        for (const login of reviewers) {
          if (!state.pr.requested_reviewers.some((r) => r.login.toLowerCase() === login.toLowerCase())) {
            state.pr.requested_reviewers.push({ login });
          }
        }
      }
      return state.pr;
    }
  };
}

describe('Pull Request Intake, Author Assignment, and Review Routing Automation', () => {
  test('posts one welcome, assigns PR author, requests maintainer reviewer via SHA-verified workflow_run, preserves existing assignees/reviewers, and is idempotent', async () => {
    const client = makePrIntakeClient({
      pr: {
        assignees: [{ login: 'co-author' }],
        requested_reviewers: [{ login: 'secondary-reviewer' }]
      }
    });

    const event = {
      workflow_run: {
        id: 5001,
        head_sha: 'deadbeef1234',
        head_branch: 'fix/docs',
        head_repository: { owner: { login: 'fork-user' } },
        pull_requests: [] // Empty on fork PRs
      }
    };

    const first = await handlePullRequestIntake({
      client,
      event,
      reviewerLogin: '@kartik-maintainer'
    });

    assert.equal(first.ok, true);
    assert.equal(first.handled, true);
    assert.equal(first.action, 'pr_intake_welcome_posted');
    assert.equal(first.errors.length, 0);
    assert.equal(first.authorAssignment.status, 'assigned_author');
    assert.deepEqual(
      first.authorAssignment.finalAssignees,
      ['co-author', 'wocs-dev']
    );
    assert.equal(first.reviewRequest.status, 'reviewer_requested');
    assert.equal(first.reviewRequest.requested, true);
    assert.deepEqual(
      first.reviewRequest.finalRequestedReviewers,
      ['secondary-reviewer', 'kartik-maintainer']
    );
    assert.equal(client.state.calls.createComment, 1);
    assert.equal(client.state.calls.addAssignees, 1);
    assert.equal(client.state.calls.requestReviewers, 1);
    assert.ok(client.state.comments[0].body.includes(MARKERS.PR_INTAKE));
    assert.ok(!/All required CI checks passed/i.test(client.state.comments[0].body));

    // Replaying workflow_run does not duplicate comment, assignment, or review request
    const second = await handlePullRequestIntake({
      client,
      event,
      reviewerLogin: 'kartik-maintainer'
    });
    assert.equal(second.ok, true);
    assert.equal(second.handled, false);
    assert.equal(second.action, 'already_welcomed');
    assert.equal(second.authorAssignment.status, 'already_assigned');
    assert.equal(second.reviewRequest.status, 'already_requested');
    assert.equal(client.state.calls.createComment, 1);
    assert.equal(client.state.calls.addAssignees, 1);
    assert.equal(client.state.calls.requestReviewers, 1);

    // Subsequent synchronize after maintainer approved current PR head SHA does not re-request
    client.state.pr.requested_reviewers = [{ login: 'secondary-reviewer' }];
    client.state.reviews.push({
      user: { login: 'kartik-maintainer' },
      state: 'APPROVED',
      commit_id: 'deadbeef1234'
    });
    const third = await handlePullRequestIntake({
      client,
      event,
      reviewerLogin: 'kartik-maintainer'
    });
    assert.equal(third.ok, true);
    assert.equal(third.handled, false);
    assert.equal(third.reviewRequest.status, 'already_approved_current_head');
    assert.equal(third.reviewRequest.requested, false);
    assert.equal(client.state.calls.requestReviewers, 1);
  });

  test('re-requests maintainer review for stale approvals, dismissed reviews, or non-approval reviews without skipping current head', async () => {
    // 1. APPROVED review on an older commit -> must request review again on new head SHA
    const staleApprovedClient = makePrIntakeClient({
      pr: {
        number: 60,
        user: { login: 'contributor-a', type: 'User' },
        head: { sha: 'new-head-sha-2' },
        assignees: [{ login: 'contributor-a' }]
      },
      comments: [
        {
          id: 1,
          body: `${MARKERS.PR_INTAKE}\nWelcome`,
          user: { login: 'github-actions[bot]', type: 'Bot' }
        }
      ],
      reviews: [
        {
          user: { login: 'kartik-maintainer' },
          state: 'APPROVED',
          commit_id: 'old-head-sha-1'
        }
      ]
    });
    const staleRes = await handlePullRequestIntake({
      client: staleApprovedClient,
      event: {
        workflow_run: {
          id: 6001,
          head_sha: 'new-head-sha-2',
          pull_requests: [{ number: 60 }]
        }
      },
      reviewerLogin: 'kartik-maintainer'
    });
    assert.equal(staleRes.ok, true);
    assert.equal(staleRes.handled, true);
    assert.equal(staleRes.reviewRequest.status, 'reviewer_requested');
    assert.equal(staleRes.reviewRequest.requested, true);
    assert.equal(staleApprovedClient.state.calls.requestReviewers, 1);

    // 2. DISMISSED review (even on current head SHA) -> must request review again
    const dismissedClient = makePrIntakeClient({
      pr: {
        number: 61,
        user: { login: 'contributor-a', type: 'User' },
        head: { sha: 'head-sha-dismissed' },
        assignees: [{ login: 'contributor-a' }]
      },
      comments: [
        {
          id: 1,
          body: `${MARKERS.PR_INTAKE}\nWelcome`,
          user: { login: 'github-actions[bot]', type: 'Bot' }
        }
      ],
      reviews: [
        {
          user: { login: 'kartik-maintainer' },
          state: 'DISMISSED',
          commit_id: 'head-sha-dismissed'
        }
      ]
    });
    const dismissedRes = await handlePullRequestIntake({
      client: dismissedClient,
      event: { action: 'reopened', pull_request: dismissedClient.state.pr },
      reviewerLogin: 'kartik-maintainer'
    });
    assert.equal(dismissedRes.ok, true);
    assert.equal(dismissedRes.reviewRequest.status, 'reviewer_requested');
    assert.equal(dismissedRes.reviewRequest.requested, true);
    assert.equal(dismissedClient.state.calls.requestReviewers, 1);

    // 3. COMMENTED review without current-head approval -> must NOT treat comment as approval
    const commentedClient = makePrIntakeClient({
      pr: {
        number: 62,
        user: { login: 'contributor-a', type: 'User' },
        head: { sha: 'head-sha-commented' },
        assignees: [{ login: 'contributor-a' }]
      },
      comments: [
        {
          id: 1,
          body: `${MARKERS.PR_INTAKE}\nWelcome`,
          user: { login: 'github-actions[bot]', type: 'Bot' }
        }
      ],
      reviews: [
        {
          user: { login: 'kartik-maintainer' },
          state: 'COMMENTED',
          commit_id: 'head-sha-commented'
        }
      ]
    });
    const commentedRes = await handlePullRequestIntake({
      client: commentedClient,
      event: {
        workflow_run: {
          id: 6002,
          head_sha: 'head-sha-commented',
          pull_requests: [{ number: 62 }]
        }
      },
      reviewerLogin: 'kartik-maintainer'
    });
    assert.equal(commentedRes.ok, true);
    assert.equal(commentedRes.reviewRequest.status, 'reviewer_requested');
    assert.equal(commentedRes.reviewRequest.requested, true);
    assert.equal(commentedClient.state.calls.requestReviewers, 1);

    // 4. CHANGES_REQUESTED after an earlier APPROVED on current head -> must request review again
    const changesClient = makePrIntakeClient({
      pr: {
        number: 63,
        user: { login: 'contributor-a', type: 'User' },
        head: { sha: 'head-sha-changes' },
        assignees: [{ login: 'contributor-a' }]
      },
      comments: [
        {
          id: 1,
          body: `${MARKERS.PR_INTAKE}\nWelcome`,
          user: { login: 'github-actions[bot]', type: 'Bot' }
        }
      ],
      reviews: [
        {
          user: { login: 'kartik-maintainer' },
          state: 'APPROVED',
          commit_id: 'head-sha-changes'
        },
        {
          user: { login: 'kartik-maintainer' },
          state: 'CHANGES_REQUESTED',
          commit_id: 'head-sha-changes'
        }
      ]
    });
    const changesRes = await handlePullRequestIntake({
      client: changesClient,
      event: {
        workflow_run: {
          id: 6003,
          head_sha: 'head-sha-changes',
          pull_requests: [{ number: 63 }]
        }
      },
      reviewerLogin: 'kartik-maintainer'
    });
    assert.equal(changesRes.ok, true);
    assert.equal(changesRes.reviewRequest.status, 'reviewer_requested');
    assert.equal(changesRes.reviewRequest.requested, true);
    assert.equal(changesClient.state.calls.requestReviewers, 1);
  });

  test('defers maintainer review request on draft PR opening until ready_for_review while assigning PR author immediately', async () => {
    const client = makePrIntakeClient({
      pr: {
        number: 150,
        draft: true,
        user: { login: 'contributor123', type: 'User' }
      }
    });

    const openedDraft = await handlePullRequestIntake({
      client,
      event: { action: 'opened', pull_request: client.state.pr },
      reviewerLogin: 'maintainer-1'
    });

    assert.equal(openedDraft.ok, true);
    assert.equal(openedDraft.handled, true);
    assert.equal(openedDraft.authorAssignment.status, 'assigned_author');
    assert.deepEqual(openedDraft.authorAssignment.finalAssignees, ['contributor123']);
    assert.equal(openedDraft.reviewRequest.status, 'deferred_draft');
    assert.equal(openedDraft.reviewRequest.requested, false);
    assert.equal(client.state.calls.requestReviewers, 0);

    // Transition to ready for review -> requests maintainer review cleanly
    client.state.pr.draft = false;
    const readyEvent = await handlePullRequestIntake({
      client,
      event: { action: 'ready_for_review', pull_request: client.state.pr },
      reviewerLogin: 'maintainer-1'
    });

    assert.equal(readyEvent.ok, true);
    assert.equal(readyEvent.handled, true);
    assert.equal(readyEvent.action, 'pr_management_updated');
    assert.equal(readyEvent.authorAssignment.status, 'already_assigned');
    assert.equal(readyEvent.reviewRequest.status, 'reviewer_requested');
    assert.equal(readyEvent.reviewRequest.requested, true);
    assert.deepEqual(readyEvent.reviewRequest.finalRequestedReviewers, ['maintainer-1']);
    assert.equal(client.state.calls.createComment, 1);
    assert.equal(client.state.calls.addAssignees, 1);
    assert.equal(client.state.calls.requestReviewers, 1);
  });

  test('never requests self-review and handles missing PR_REVIEWER variable with explicit warning', async () => {
    const selfClient = makePrIntakeClient({
      pr: { number: 51, user: { login: 'MaintainerUser', type: 'User' } }
    });
    const selfRes = await handlePullRequestIntake({
      client: selfClient,
      event: { action: 'opened', pull_request: selfClient.state.pr },
      reviewerLogin: 'maintaineruser'
    });
    assert.equal(selfRes.ok, true);
    assert.equal(selfRes.reviewRequest.status, 'skipped_self_review');
    assert.equal(selfRes.reviewRequest.requested, false);
    assert.equal(selfClient.state.calls.requestReviewers, 0);

    const missingVarClient = makePrIntakeClient({
      pr: { number: 52, user: { login: 'contributor-b', type: 'User' } }
    });
    const missingVarRes = await handlePullRequestIntake({
      client: missingVarClient,
      event: { action: 'reopened', pull_request: missingVarClient.state.pr },
      reviewerLogin: ''
    });
    assert.equal(missingVarRes.ok, true);
    assert.equal(missingVarRes.reviewRequest.status, 'missing_reviewer_config');
    assert.equal(missingVarRes.reviewRequest.requested, false);
    assert.ok(missingVarRes.warnings.some((w) => w.includes('PR_REVIEWER')));
    assert.equal(missingVarClient.state.calls.requestReviewers, 0);
  });

  test('ignores bot PRs, non-main PRs, and resists human-spoofed intake markers', async () => {
    const spoofClient = makePrIntakeClient({
      pr: { number: 6, user: { login: 'contributor-1', type: 'User' } },
      comments: [
        {
          id: 1,
          body: `${MARKERS.PR_INTAKE} spoofed`,
          user: { login: 'attacker', type: 'User' }
        }
      ]
    });

    const botResult = await handlePullRequestIntake({
      client: spoofClient,
      event: {
        action: 'opened',
        pull_request: {
          number: 5,
          state: 'open',
          base: { ref: 'main' },
          user: { login: 'dependabot[bot]', type: 'Bot' }
        }
      }
    });
    assert.equal(botResult.handled, false);
    assert.equal(spoofClient.state.calls.createComment, 0);
    assert.equal(spoofClient.state.calls.addAssignees, 0);

    const nonMainResult = await handlePullRequestIntake({
      client: spoofClient,
      event: {
        action: 'opened',
        pull_request: {
          number: 7,
          state: 'open',
          base: { ref: 'develop' },
          user: { login: 'human-dev', type: 'User' }
        }
      }
    });
    assert.equal(nonMainResult.handled, false);
    assert.equal(nonMainResult.action, 'skipped_non_main_base');

    const humanResult = await handlePullRequestIntake({
      client: spoofClient,
      event: { action: 'opened', pull_request: spoofClient.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(humanResult.ok, true);
    assert.equal(humanResult.handled, true);
    assert.equal(spoofClient.state.calls.createComment, 1);
    assert.equal(spoofClient.state.calls.addAssignees, 1);
    assert.equal(spoofClient.state.calls.requestReviewers, 1);
  });

  test('runs welcome, author assignment, and reviewer routing independently when any operation fails', async () => {
    // 1. Welcome comment fails -> author assignment and reviewer request STILL succeed
    const commentDenied = makePrIntakeClient({ failOnComment: true });
    const r1 = await handlePullRequestIntake({
      client: commentDenied,
      event: { action: 'opened', pull_request: commentDenied.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(r1.ok, false);
    assert.equal(r1.action, 'pr_intake_partial_failure');
    assert.equal(r1.welcome.ok, false);
    assert.equal(r1.welcome.failed, true);
    assert.equal(r1.welcome.mutated, false);
    assert.match(r1.welcome.error, /HTTP 403.*Workflow permissions/i);
    assert.equal(r1.authorAssignment.ok, true);
    assert.equal(r1.authorAssignment.status, 'assigned_author');
    assert.deepEqual(commentDenied.state.pr.assignees, [{ login: 'wocs-dev' }]);
    assert.equal(r1.reviewRequest.ok, true);
    assert.equal(r1.reviewRequest.requested, true);
    assert.deepEqual(commentDenied.state.pr.requested_reviewers, [{ login: 'maintainer-1' }]);
    assert.equal(r1.errors.length, 1);

    // 2. Author assignment fails -> welcome comment and reviewer request STILL succeed
    const assignDenied = makePrIntakeClient({ failOnAssign: true });
    const r2 = await handlePullRequestIntake({
      client: assignDenied,
      event: { action: 'opened', pull_request: assignDenied.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(r2.ok, false);
    assert.equal(r2.action, 'pr_intake_partial_failure');
    assert.equal(r2.welcome.ok, true);
    assert.equal(r2.welcome.mutated, true);
    assert.equal(r2.authorAssignment.ok, false);
    assert.equal(r2.authorAssignment.failed, true);
    assert.equal(r2.authorAssignment.mutated, false);
    assert.match(r2.authorAssignment.error, /assigning PR author.*HTTP 403/i);
    assert.equal(r2.reviewRequest.ok, true);
    assert.equal(r2.reviewRequest.requested, true);
    assert.deepEqual(assignDenied.state.pr.requested_reviewers, [{ login: 'maintainer-1' }]);
    assert.equal(r2.errors.length, 1);

    // 3. Reviewer request fails -> welcome comment and PR author assignment are NOT undone
    const reviewDenied = makePrIntakeClient({ failOnReviewer: true });
    const r3 = await handlePullRequestIntake({
      client: reviewDenied,
      event: { action: 'opened', pull_request: reviewDenied.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(r3.ok, false);
    assert.equal(r3.action, 'pr_intake_partial_failure');
    assert.equal(r3.welcome.ok, true);
    assert.equal(r3.authorAssignment.ok, true);
    assert.equal(r3.authorAssignment.status, 'assigned_author');
    assert.deepEqual(reviewDenied.state.pr.assignees, [{ login: 'wocs-dev' }]);
    assert.equal(reviewDenied.state.calls.removeAssignees, 0);
    assert.equal(r3.reviewRequest.ok, false);
    assert.equal(r3.reviewRequest.failed, true);
    assert.equal(r3.reviewRequest.requested, false);
    assert.match(r3.reviewRequest.error, /requesting review.*HTTP 403/i);
    assert.equal(r3.errors.length, 1);

    // 4. All three operations fail or fail API verification -> all errors reported, zero false success
    const allFailClient = makePrIntakeClient({
      failOnListComments: true,
      skipAssignEffect: true,
      skipReviewerEffect: true
    });
    const r4 = await handlePullRequestIntake({
      client: allFailClient,
      event: { action: 'opened', pull_request: allFailClient.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(r4.ok, false);
    assert.equal(r4.handled, false);
    assert.equal(r4.action, 'pr_intake_failed');
    assert.equal(r4.welcome.ok, false);
    assert.equal(r4.authorAssignment.ok, false);
    assert.equal(r4.reviewRequest.ok, false);
    assert.equal(r4.reviewRequest.requested, false);
    assert.equal(r4.errors.length, 3);
    assert.ok(r4.errors.some((e) => /HTTP 500/.test(e)));
    assert.ok(r4.errors.some((e) => /assignee verification failed/i.test(e)));
    assert.ok(r4.errors.some((e) => /reviewer verification failed/i.test(e)));
  });

  test('accurately evaluates current-head review state transitions across dismissals, changes requested, stale commits, and comments', async () => {
    // 1. APPROVED followed by DISMISSED on same head -> must re-request review
    const approvedThenDismissed = makePrIntakeClient({
      pr: {
        number: 71,
        user: { login: 'dev', type: 'User' },
        head: { sha: 'head-a' },
        assignees: [{ login: 'dev' }]
      },
      comments: [{ id: 1, user: { login: 'github-actions[bot]' }, body: `${MARKERS.PR_INTAKE}\nHi` }],
      reviews: [
        { user: { login: 'maintainer-1' }, state: 'APPROVED', commit_id: 'head-a', submitted_at: '2026-05-01T10:00:00Z' },
        { user: { login: 'maintainer-1' }, state: 'DISMISSED', commit_id: 'head-a', submitted_at: '2026-05-01T11:00:00Z' }
      ]
    });
    const res1 = await handlePullRequestIntake({
      client: approvedThenDismissed,
      event: { action: 'reopened', pull_request: approvedThenDismissed.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(res1.reviewRequest.status, 'reviewer_requested');
    assert.equal(approvedThenDismissed.state.calls.requestReviewers, 1);

    // 2. APPROVED followed by CHANGES_REQUESTED on same head -> must re-request review
    const approvedThenChanges = makePrIntakeClient({
      pr: {
        number: 72,
        user: { login: 'dev', type: 'User' },
        head: { sha: 'head-b' },
        assignees: [{ login: 'dev' }]
      },
      comments: [{ id: 1, user: { login: 'github-actions[bot]' }, body: `${MARKERS.PR_INTAKE}\nHi` }],
      reviews: [
        { user: { login: 'maintainer-1' }, state: 'APPROVED', commit_id: 'head-b', submitted_at: '2026-05-01T10:00:00Z' },
        { user: { login: 'maintainer-1' }, state: 'CHANGES_REQUESTED', commit_id: 'head-b', submitted_at: '2026-05-01T12:00:00Z' }
      ]
    });
    const res2 = await handlePullRequestIntake({
      client: approvedThenChanges,
      event: { action: 'reopened', pull_request: approvedThenChanges.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(res2.reviewRequest.status, 'reviewer_requested');
    assert.equal(approvedThenChanges.state.calls.requestReviewers, 1);

    // 3. Current-head APPROVED alongside stale CHANGES_REQUESTED on an older commit (even out of array order) -> must NOT invalidate current-head approval
    const currentApprovedWithStaleChanges = makePrIntakeClient({
      pr: {
        number: 73,
        user: { login: 'dev', type: 'User' },
        head: { sha: 'new-head-c' },
        assignees: [{ login: 'dev' }]
      },
      comments: [{ id: 1, user: { login: 'github-actions[bot]' }, body: `${MARKERS.PR_INTAKE}\nHi` }],
      reviews: [
        { user: { login: 'maintainer-1' }, state: 'APPROVED', commit_id: 'new-head-c', submitted_at: '2026-05-02T10:00:00Z' },
        { user: { login: 'maintainer-1' }, state: 'CHANGES_REQUESTED', commit_id: 'old-head-c', submitted_at: '2026-05-01T10:00:00Z' }
      ]
    });
    const res3 = await handlePullRequestIntake({
      client: currentApprovedWithStaleChanges,
      event: { action: 'reopened', pull_request: currentApprovedWithStaleChanges.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(res3.reviewRequest.status, 'already_approved_current_head');
    assert.equal(currentApprovedWithStaleChanges.state.calls.requestReviewers, 0);

    // 4. Standalone DISMISSED and COMMENTED reviews -> neither counts as approval
    for (const soloState of ['DISMISSED', 'COMMENTED']) {
      const soloClient = makePrIntakeClient({
        pr: {
          number: 74,
          user: { login: 'dev', type: 'User' },
          head: { sha: 'head-d' },
          assignees: [{ login: 'dev' }]
        },
        comments: [{ id: 1, user: { login: 'github-actions[bot]' }, body: `${MARKERS.PR_INTAKE}\nHi` }],
        reviews: [{ user: { login: 'maintainer-1' }, state: soloState, commit_id: 'head-d' }]
      });
      const soloRes = await handlePullRequestIntake({
        client: soloClient,
        event: { action: 'reopened', pull_request: soloClient.state.pr },
        reviewerLogin: 'maintainer-1'
      });
      assert.equal(soloRes.reviewRequest.status, 'reviewer_requested', `Expected re-request for ${soloState}`);
      assert.equal(soloClient.state.calls.requestReviewers, 1);
    }

    // 5. Current-head approval with no subsequent invalidating review -> skip duplicate request
    const validCurrent = makePrIntakeClient({
      pr: {
        number: 75,
        user: { login: 'dev', type: 'User' },
        head: { sha: 'head-e' },
        assignees: [{ login: 'dev' }]
      },
      comments: [{ id: 1, user: { login: 'github-actions[bot]' }, body: `${MARKERS.PR_INTAKE}\nHi` }],
      reviews: [
        { user: { login: 'maintainer-1' }, state: 'APPROVED', commit_id: 'head-e', submitted_at: '2026-05-03T10:00:00Z' },
        { user: { login: 'maintainer-1' }, state: 'COMMENTED', commit_id: 'head-e', submitted_at: '2026-05-03T11:00:00Z' }
      ]
    });
    const res5 = await handlePullRequestIntake({
      client: validCurrent,
      event: { action: 'reopened', pull_request: validCurrent.state.pr },
      reviewerLogin: 'maintainer-1'
    });
    assert.equal(res5.reviewRequest.status, 'already_approved_current_head');
    assert.equal(validCurrent.state.calls.requestReviewers, 0);
  });
});
