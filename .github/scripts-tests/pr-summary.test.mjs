import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCiJobs,
  generateCiSummaryComment,
  handleWorkflowRunCompleted
} from '../scripts/pr-summary.mjs';
import { EXPECTED_CI_JOBS, MARKERS } from '../scripts/lib/constants.mjs';

function makePassingJobs() {
  return EXPECTED_CI_JOBS.map((name) => ({
    name,
    status: 'completed',
    conclusion: 'success'
  }));
}

describe('Pull Request CI Summary Automation', () => {
  test('never reports passing unless every expected job is present, unique, completed, and successful', () => {
    const passing = evaluateCiJobs(makePassingJobs());
    assert.equal(passing.allPassed, true);

    // Missing job
    const missing = evaluateCiJobs(makePassingJobs().slice(0, -1));
    assert.equal(missing.allPassed, false);
    assert.equal(missing.missingJobs.length, 1);

    // Skipped job
    const withSkipped = makePassingJobs();
    withSkipped[0].conclusion = 'skipped';
    const skippedEval = evaluateCiJobs(withSkipped);
    assert.equal(skippedEval.allPassed, false);

    // Duplicate job
    const withDup = [...makePassingJobs(), { ...makePassingJobs()[0] }];
    const dupEval = evaluateCiJobs(withDup);
    assert.equal(dupEval.allPassed, false);
    assert.equal(dupEval.duplicateJobs.length, 1);

    // Incomplete job
    const withInProgress = makePassingJobs();
    withInProgress[2].status = 'in_progress';
    const incEval = evaluateCiJobs(withInProgress);
    assert.equal(incEval.allPassed, false);

    // Unexpected extra job is rejected under strict parity evaluation
    const withExtra = [...makePassingJobs(), { name: 'rogue-job', status: 'completed', conclusion: 'success' }];
    const extraEval = evaluateCiJobs(withExtra, EXPECTED_CI_JOBS, 'success');
    assert.equal(extraEval.allPassed, false);
    assert.deepEqual(extraEval.unexpectedJobs, ['rogue-job']);

    // Non-success overall conclusion is rejected even if all expected jobs look passing
    const failedOverall = evaluateCiJobs(makePassingJobs(), EXPECTED_CI_JOBS, 'failure');
    assert.equal(failedOverall.allPassed, false);

    // Empty jobs never claim pass
    assert.equal(evaluateCiJobs([], EXPECTED_CI_JOBS, 'success').allPassed, false);

    // Summary markdown verifies wording
    const failBody = generateCiSummaryComment({
      jobs: withSkipped,
      runUrl: 'https://example.test/runs/1',
      overallConclusion: 'success'
    });
    assert.ok(failBody.includes('did not cleanly pass'));
    assert.ok(!failBody.includes('All required CI checks passed'));
  });

  test('creates summary once with PR welcome and updates existing marker comment cleanly', async () => {
    const comments = [
      { id: 1, user: { login: 'reviewer-human', type: 'User' }, body: 'Random reviewer comment' }
    ];
    let created = 0;
    let updated = 0;

    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async (num) => ({ number: num, user: { login: 'dev-user' } }),
      listWorkflowRunJobs: async () => makePassingJobs(),
      listComments: async () => comments,
      createComment: async (num, body) => {
        created += 1;
        const doc = {
          id: 50,
          user: { login: 'github-actions[bot]', type: 'Bot' },
          body
        };
        comments.push(doc);
        return doc;
      },
      updateComment: async (id, body) => {
        updated += 1;
        const target = comments.find((c) => c.id === id);
        target.body = body;
        return target;
      }
    };

    const event = {
      action: 'completed',
      workflow_run: {
        id: 1001,
        conclusion: 'success',
        html_url: 'https://github.com/TGW-Innovators/EventBuddy-TGW/actions/runs/1001',
        pull_requests: [{ number: 33 }]
      }
    };

    // First run creates comment with welcome banner
    const r1 = await handleWorkflowRunCompleted({ client, event });
    assert.equal(r1.action, 'summary_created');
    assert.equal(created, 1);
    assert.ok(comments[1].body.includes(MARKERS.PR_CI_SUMMARY));
    assert.ok(comments[1].body.includes(MARKERS.PR_WELCOME));
    assert.ok(comments[1].body.includes('All required CI checks passed'));

    // Second run updates existing comment instead of creating duplicates
    const r2 = await handleWorkflowRunCompleted({ client, event });
    assert.equal(r2.action, 'summary_updated');
    assert.equal(created, 1);
    assert.equal(updated, 1);
  });

  test('handles jobs API failures without claiming CI success', async () => {
    let postedBody = '';
    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async (num) => ({ number: num, user: { login: 'dev-user' } }),
      listWorkflowRunJobs: async () => {
        throw new Error('GitHub API GET /actions/runs/99/jobs failed with HTTP 502');
      },
      listComments: async () => [],
      createComment: async (num, body) => {
        postedBody = body;
        return { id: 77 };
      }
    };

    const res = await handleWorkflowRunCompleted({
      client,
      event: {
        action: 'completed',
        workflow_run: {
          id: 99,
          conclusion: 'success',
          pull_requests: [{ number: 40 }]
        }
      }
    });

    assert.equal(res.hadError, true);
    assert.ok(postedBody.includes('Error Retrieving CI Job Details'));
    assert.ok(!postedBody.includes('All required CI checks passed'));
  });

  test('skips duplicate welcome when PR intake marker exists and preserves passing CI result on HTTP 403 comment write denial', async () => {
    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async (num) => ({
        number: num,
        user: { login: 'fork-user' },
        head: { sha: 'abc123' }
      }),
      listPullRequests: async () => [
        {
          number: 51,
          user: { login: 'fork-user' },
          head: { sha: 'abc123' }
        }
      ],
      listWorkflowRunJobs: async () => makePassingJobs(),
      listComments: async () => [
        {
          id: 10,
          body: `${MARKERS.PR_INTAKE}\nWelcome!`,
          user: { login: 'github-actions[bot]', type: 'Bot' }
        }
      ],
      createComment: async () => {
        const err = new Error('HTTP 403 Resource not accessible by integration');
        err.status = 403;
        throw err;
      }
    };

    const res = await handleWorkflowRunCompleted({
      client,
      event: {
        action: 'completed',
        workflow_run: {
          id: 2026,
          head_sha: 'abc123',
          conclusion: 'success',
          pull_requests: [] // Fork PRs have empty pull_requests
        }
      }
    });

    assert.equal(res.action, 'summary_comment_permission_denied');
    assert.equal(res.commentPermissionDenied, true);
    assert.equal(res.ciPassed, true);
    assert.equal(res.hadError, false);
    assert.ok(res.commentBody.includes('All required CI checks passed'));
    assert.ok(!res.commentBody.includes(MARKERS.PR_WELCOME));
  });
});
