import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGitHubClient } from '../scripts/lib/github-client.mjs';
import {
  DEFAULT_SECONDARY_RATE_LIMIT_WAIT_MS,
  createCommentWithMarkerReconciliation,
  fetchWithRetry
} from '../scripts/lib/retry.mjs';
import { resolvePullRequestFromWorkflowRun } from '../scripts/lib/workflow-run-pr.mjs';
import {
  REQUIRED_WORKFLOWS,
  validateWorkflowContent
} from './validate-workflows.mjs';

function readWorkflow(name) {
  return fs.readFileSync(`.github/workflows/${name}`, 'utf8');
}

describe('Workflow Integration, Security & Retry Contract Tests', () => {
  test('all EventBuddy workflows satisfy zero pull_request_target, SHA pinning, and least-privilege contracts', () => {
    for (const wf of REQUIRED_WORKFLOWS) {
      const content = readWorkflow(wf);
      const res = validateWorkflowContent(wf, content);
      assert.equal(res.valid, true, `${wf} failed validation: ${res.errors.join('; ')}`);
      assert.doesNotMatch(content, /pull_request_target/);
      assert.doesNotMatch(content, /head\.(sha|ref)/);
    }

    // Negative security checks: regressions must be caught by validateWorkflowContent
    const policy = readWorkflow('pull-request-policy.yml');
    assert.equal(
      validateWorkflowContent('pull-request-policy.yml', policy.replace('pull_request:', 'pull_request_target:')).valid,
      false
    );
    assert.equal(
      validateWorkflowContent('pull-request-policy.yml', policy.replace(/workflow_dispatch:[\s\S]*?type:\s*number\r?\n/, '')).valid,
      false
    );

    const commands = readWorkflow('issue-commands.yml');
    assert.equal(
      validateWorkflowContent('issue-commands.yml', commands.replace('cancel-in-progress: false', 'cancel-in-progress: true')).valid,
      false
    );
    assert.equal(
      validateWorkflowContent('issue-commands.yml', commands.replace('actions: write', 'actions: read')).valid,
      false
    );
  });

  test('fetchWithRetry retries GET 503/429 with Retry-After, never retries 403/404, and never blind-retries POST', async () => {
    let getAttempts = 0;
    const okRes = await fetchWithRetry(
      async () => {
        getAttempts += 1;
        if (getAttempts === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ 'Retry-After': '0' }),
            text: async () => 'rate limited'
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => '{"ok":true}'
        };
      },
      'https://api.github.com/repos/TGW-Innovators/EventBuddy-TGW/issues/1',
      { method: 'GET' },
      { maxRetries: 2, baseDelayMs: 1 }
    );
    assert.equal(okRes.status, 200);
    assert.equal(getAttempts, 2);

    let postAttempts = 0;
    const postRes = await fetchWithRetry(
      async () => {
        postAttempts += 1;
        return {
          ok: false,
          status: 503,
          headers: new Headers(),
          text: async () => 'service unavailable'
        };
      },
      'https://api.github.com/repos/TGW-Innovators/EventBuddy-TGW/issues/1/comments',
      { method: 'POST', body: JSON.stringify({ body: 'hello' }) },
      { maxRetries: 2, baseDelayMs: 1 }
    );
    assert.equal(postRes.status, 503);
    assert.equal(postAttempts, 1);

    let forbiddenAttempts = 0;
    const res403 = await fetchWithRetry(
      async () => {
        forbiddenAttempts += 1;
        return {
          ok: false,
          status: 403,
          headers: new Headers(),
          text: async () => 'forbidden'
        };
      },
      'https://api.github.com/repos/TGW-Innovators/EventBuddy-TGW/issues/1',
      { method: 'GET' },
      { maxRetries: 3, baseDelayMs: 1 }
    );
    assert.equal(res403.status, 403);
    assert.equal(forbiddenAttempts, 1);
  });

  test('createGitHubClient fails closed on malformed JSON, paginates without arbitrary caps, and handles dispatchWorkflow + 404 permissions', async () => {
    let dispatched = null;
    const mockFetch = async (url, opts = {}) => {
      if (url.includes('/pulls?') && url.includes('state=open')) {
        const page = Number(new URL(url).searchParams.get('page'));
        if (page === 1) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ number: i + 1 })))
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify([{ number: 101 }])
        };
      }
      if (url.includes('/collaborators/stranger/permission')) {
        return { ok: false, status: 404, headers: new Headers(), text: async () => '{"message":"Not Found"}' };
      }
      if (url.includes('/actions/workflows/pull-request-policy.yml/dispatches')) {
        dispatched = JSON.parse(opts.body);
        return { ok: true, status: 204, headers: new Headers(), text: async () => '' };
      }
      if (url.includes('/issues/badjson')) {
        return { ok: true, status: 200, headers: new Headers(), text: async () => '<html>gateway error</html>' };
      }
      return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
    };

    const client = createGitHubClient('test-token', 'TGW-Innovators/EventBuddy-TGW', mockFetch, {
      baseDelayMs: 1
    });

    const prs = await client.listPullRequests({ state: 'open' });
    assert.equal(prs.length, 101);

    const perm = await client.getCollaboratorPermission('stranger');
    assert.deepEqual(perm, { permission: 'none' });

    await client.dispatchWorkflow('pull-request-policy.yml', 'main', { pr_number: '12' });
    assert.deepEqual(dispatched, { ref: 'main', inputs: { pr_number: '12' } });

    await assert.rejects(() => client.getIssue('badjson'), /Failed to parse JSON response/);
  });

  test('createCommentWithMarkerReconciliation issues at most one recovery POST and reconciles existing bot comments', async () => {
    const marker = '<!-- eventbuddy:test:v1 -->';
    let postCount = 0;
    const comments = [];
    const client = {
      listIssueComments: async () => comments,
      createComment: async (_num, body) => {
        postCount += 1;
        if (postCount === 1) {
          const err = new Error('network timeout');
          throw err;
        }
        const doc = { id: 2, user: { login: 'github-actions[bot]' }, body };
        comments.push(doc);
        return doc;
      }
    };

    const recovered = await createCommentWithMarkerReconciliation({
      client,
      issueNumber: 9,
      body: `${marker}\nHello`,
      marker,
      isTrustedComment: (c) => c.user?.login === 'github-actions[bot]'
    });
    assert.equal(recovered.created, true);
    assert.equal(recovered.reconciled, true);
    assert.equal(postCount, 2);
  });

  test('resolvePullRequestFromWorkflowRun resolves same-repo and fork PRs safely and rejects malformed or mismatched payloads', async () => {
    const forkPr = {
      number: 77,
      head: {
        sha: 'deadbeef1234',
        ref: 'fix/thing',
        repo: { full_name: 'fork-owner/EventBuddy-TGW' }
      }
    };
    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async () => forkPr,
      listPullRequests: async ({ head }) => (head === 'fork-owner:fix/thing' ? [forkPr] : [])
    };

    const resolvedFork = await resolvePullRequestFromWorkflowRun({
      client,
      run: {
        id: 1,
        head_sha: 'deadbeef1234',
        head_branch: 'fix/thing',
        head_repository: { full_name: 'fork-owner/EventBuddy-TGW', owner: { login: 'fork-owner' } },
        pull_requests: []
      }
    });
    assert.equal(resolvedFork.verified, true);
    assert.equal(resolvedFork.prNumber, 77);

    const mismatched = await resolvePullRequestFromWorkflowRun({
      client,
      run: {
        id: 2,
        head_sha: 'different-sha',
        pull_requests: [{ number: 77 }]
      }
    });
    assert.equal(mismatched.verified, false);
    assert.match(mismatched.reason, /does not match/);
  });

  test('fetchWithRetry enforces full Retry-After (numeric and HTTP-date), handles primary & secondary rate-limit 403s, and never retries ordinary permission 403s or blind POSTs', async () => {
    const fixedNow = Date.parse('2026-12-03T12:00:00.000Z');
    const url = 'https://api.github.com/repos/TGW-Innovators/EventBuddy-TGW/issues/1';

    // 1. 429 with numeric Retry-After > default maxDelayMs (must NOT truncate 30s down to 5s)
    const numericWaits = [];
    let numAttempt = 0;
    const resNum = await fetchWithRetry(
      async () => {
        numAttempt += 1;
        if (numAttempt === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ 'Retry-After': '30' }),
            text: async () => '{"message":"rate limit"}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => numericWaits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resNum.status, 200);
    assert.deepEqual(numericWaits, [30_000]);

    // 2. 429 with HTTP-date Retry-After > maxDelayMs (45s wait honored in full)
    const dateWaits = [];
    let dateAttempt = 0;
    const targetDate = new Date(fixedNow + 45_000).toUTCString();
    const resDate = await fetchWithRetry(
      async () => {
        dateAttempt += 1;
        if (dateAttempt === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ 'Retry-After': targetDate }),
            text: async () => '{"message":"rate limit"}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => dateWaits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resDate.status, 200);
    assert.deepEqual(dateWaits, [45_000]);

    // 3. Secondary rate-limit HTTP 403 WITH Retry-After (respects exact 12s wait)
    const secWithHeaderWaits = [];
    let secHeaderAttempt = 0;
    const resSecHeader = await fetchWithRetry(
      async () => {
        secHeaderAttempt += 1;
        if (secHeaderAttempt === 1) {
          return {
            ok: false,
            status: 403,
            headers: new Headers({ 'Retry-After': '12' }),
            text: async () => '{"message":"You have exceeded a secondary rate limit."}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => secWithHeaderWaits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resSecHeader.status, 200);
    assert.deepEqual(secWithHeaderWaits, [12_000]);

    // 4. Secondary rate-limit HTTP 403 WITHOUT Retry-After (waits documented >= 60s minimum)
    const secNoHeaderWaits = [];
    let secNoHeaderAttempt = 0;
    const resSecNoHeader = await fetchWithRetry(
      async () => {
        secNoHeaderAttempt += 1;
        if (secNoHeaderAttempt === 1) {
          return {
            ok: false,
            status: 403,
            headers: new Headers(),
            text: async () => '{"message":"You have exceeded a secondary rate limit. Please wait a few minutes."}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => secNoHeaderWaits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resSecNoHeader.status, 200);
    assert.equal(secNoHeaderWaits[0], DEFAULT_SECONDARY_RATE_LIMIT_WAIT_MS);
    assert.ok(secNoHeaderWaits[0] >= 60_000);

    // 5. Primary rate limit exhaustion via X-RateLimit-Remaining: 0 and X-RateLimit-Reset
    const primaryWaits = [];
    let primaryAttempt = 0;
    const resetEpochSec = Math.floor(fixedNow / 1000) + 25;
    const resPrimary = await fetchWithRetry(
      async () => {
        primaryAttempt += 1;
        if (primaryAttempt === 1) {
          return {
            ok: false,
            status: 403,
            headers: new Headers({
              'X-RateLimit-Remaining': '0',
              'X-RateLimit-Reset': String(resetEpochSec)
            }),
            text: async () => '{"message":"API rate limit exceeded"}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => primaryWaits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resPrimary.status, 200);
    assert.deepEqual(primaryWaits, [25_000]);

    // 6. Ordinary permission-denied HTTP 403 (not a rate limit) -> zero retries, zero waits
    const permWaits = [];
    let permAttempts = 0;
    const resPerm = await fetchWithRetry(
      async () => {
        permAttempts += 1;
        return {
          ok: false,
          status: 403,
          headers: new Headers(),
          text: async () => '{"message":"Resource not accessible by integration"}'
        };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => permWaits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resPerm.status, 403);
    assert.equal(permAttempts, 1);
    assert.deepEqual(permWaits, []);

    // 7. Non-idempotent comment POST is never blindly retried even on rate limit 429
    const postWaits = [];
    let postAttempts = 0;
    const resPost = await fetchWithRetry(
      async () => {
        postAttempts += 1;
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'Retry-After': '10' }),
          text: async () => '{"message":"rate limit"}'
        };
      },
      `${url}/comments`,
      { method: 'POST', body: JSON.stringify({ body: 'hi' }) },
      { sleepFn: async (ms) => postWaits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resPost.status, 429);
    assert.equal(postAttempts, 1);
    assert.deepEqual(postWaits, []);

    // 8. HTTP 429 without Retry-After and without exhausted-primary headers waits >= 60s
    const unheaded429Waits = [];
    let unheaded429Attempt = 0;
    const res429Secondary = await fetchWithRetry(
      async () => {
        unheaded429Attempt += 1;
        if (unheaded429Attempt === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ 'X-RateLimit-Remaining': '4999' }),
            text: async () => '{"message":"Too many requests"}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => unheaded429Waits.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(res429Secondary.status, 200);
    assert.deepEqual(unheaded429Waits, [DEFAULT_SECONDARY_RATE_LIMIT_WAIT_MS]);
    assert.ok(unheaded429Waits[0] >= 60_000);

    // 9. Repeated unheaded secondary rate limits (both 429 and 403) scale fallback exponentially while remaining bounded
    const repeated429Waits = [];
    let repeated429Attempts = 0;
    const resRepeated429 = await fetchWithRetry(
      async () => {
        repeated429Attempts += 1;
        return {
          ok: false,
          status: 429,
          headers: new Headers(),
          text: async () => '{"message":"You have exceeded a secondary rate limit."}'
        };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => repeated429Waits.push(ms), nowFn: () => fixedNow, maxAttempts: 3 }
    );
    assert.equal(resRepeated429.status, 429);
    assert.equal(repeated429Attempts, 3);
    assert.deepEqual(repeated429Waits, [60_000, 120_000]);
    assert.ok(repeated429Waits[1] > repeated429Waits[0]);

    const repeated403Waits = [];
    let repeated403Attempts = 0;
    const resRepeated403 = await fetchWithRetry(
      async () => {
        repeated403Attempts += 1;
        return {
          ok: false,
          status: 403,
          headers: new Headers(),
          text: async () => '{"message":"You have exceeded a secondary rate limit."}'
        };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => repeated403Waits.push(ms), nowFn: () => fixedNow, maxAttempts: 3 }
    );
    assert.equal(resRepeated403.status, 403);
    assert.equal(repeated403Attempts, 3);
    assert.deepEqual(repeated403Waits, [60_000, 120_000]);

    // 10. Combined Retry-After + primary X-RateLimit-Reset always selects a wait satisfying BOTH constraints (never the shorter)
    const bothWaits1 = [];
    let bothAttempt1 = 0;
    const resBoth1 = await fetchWithRetry(
      async () => {
        bothAttempt1 += 1;
        if (bothAttempt1 === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({
              'Retry-After': '15',
              'X-RateLimit-Remaining': '0',
              'X-RateLimit-Reset': String(Math.floor(fixedNow / 1000) + 75)
            }),
            text: async () => '{"message":"rate limit"}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => bothWaits1.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resBoth1.status, 200);
    assert.deepEqual(bothWaits1, [75_000]);

    const bothWaits2 = [];
    let bothAttempt2 = 0;
    const resBoth2 = await fetchWithRetry(
      async () => {
        bothAttempt2 += 1;
        if (bothAttempt2 === 1) {
          return {
            ok: false,
            status: 403,
            headers: new Headers({
              'Retry-After': '90',
              'X-RateLimit-Remaining': '0',
              'X-RateLimit-Reset': String(Math.floor(fixedNow / 1000) + 30)
            }),
            text: async () => '{"message":"API rate limit exceeded"}'
          };
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' };
      },
      url,
      { method: 'GET' },
      { sleepFn: async (ms) => bothWaits2.push(ms), nowFn: () => fixedNow }
    );
    assert.equal(resBoth2.status, 200);
    assert.deepEqual(bothWaits2, [90_000]);
  });
});
