import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyChangedFiles,
  parseLabelerConfig
} from '../scripts/lib/labeler-config.mjs';
import { handlePullRequestLabeling } from '../scripts/pr-labeler.mjs';

describe('Pull Request Category Labeler & Issue Label Inheritance Automation', () => {
  test('parseLabelerConfig ignores unauthorized WOCS labels and matches EventBuddy paths cleanly', () => {
    const rules = parseLabelerConfig(`
backend:
  - changed-files:
      - any-glob-to-any-file:
          - "backend/**"
wocs:
  - changed-files:
      - any-glob-to-any-file:
          - "**/*"
level 2:
  - changed-files:
      - any-glob-to-any-file:
          - "**/*"
testing:
  - changed-files:
      - any-glob-to-any-file:
          - "**/*.test.*"
`);

    assert.deepEqual(Object.keys(rules), ['backend', 'testing']);
    const matched = classifyChangedFiles(
      [{ filename: 'backend/routes/rounds.js' }, { filename: 'backend/tests/rounds.test.js' }],
      rules
    );
    assert.deepEqual(matched, ['backend', 'testing']);
  });

  test('applies missing category labels additively, preserves manual labels, creates missing repo labels race-safely on 422, and verifies final PR state', async () => {
    let prLabels = [{ name: 'wocs' }, { name: 'level 2' }];
    const repoLabels = [{ name: 'documentation' }];
    let createCalls = 0;

    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async () => ({
        number: 18,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'contributor-a', type: 'User' },
        labels: prLabels
      }),
      listPullRequestFiles: async () => [
        { filename: 'backend/routes/rounds.js' },
        { filename: 'backend/tests/rounds.test.js' },
        { filename: '.github/workflows/ci.yml' }
      ],
      listRepositoryLabels: async () => repoLabels,
      createLabel: async (def) => {
        createCalls += 1;
        if (def.name === 'backend') {
          repoLabels.push({ name: 'backend' });
          const err = new Error('GitHub API POST /labels failed with HTTP 422: already_exists');
          err.status = 422;
          throw err;
        }
        repoLabels.push({ name: def.name });
        return { name: def.name };
      },
      addLabels: async (num, labels) => {
        for (const name of labels) {
          prLabels.push({ name });
        }
        return prLabels;
      }
    };

    const result = await handlePullRequestLabeling({
      client,
      dispatchPrNumber: 18
    });

    assert.equal(result.handled, true);
    assert.equal(result.action, 'labels_applied');
    assert.ok(createCalls >= 1);
    assert.deepEqual(
      result.appliedLabels.sort(),
      ['backend', 'ci', 'github-actions', 'testing']
    );
    assert.ok(result.finalLabels.includes('wocs'));
    assert.ok(result.finalLabels.includes('level 2'));
    assert.ok(!result.appliedLabels.includes('wocs'));
    assert.ok(!result.appliedLabels.includes('level 1'));
  });

  test('inherits all valid linked-issue labels including WOCS labels, preserves existing labels, deduplicates case-insensitively, and runs idempotently', async () => {
    const prLabels = [{ name: 'good-pr' }, { name: 'Bug' }];
    const fetchedIssueNumbers = [];
    let addCalls = 0;

    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async () => ({
        number: 150,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'contributor123', type: 'User' },
        body: 'Fixes #123',
        labels: prLabels
      }),
      getIssue: async (num) => {
        fetchedIssueNumbers.push(num);
        if (num === 123) {
          return {
            number: 123,
            state: 'open',
            labels: [{ name: 'bug' }, { name: 'wocs' }, { name: 'level 2' }, { name: 'backend' }]
          };
        }
        throw new Error(`Unexpected issue fetch #${num}`);
      },
      listPullRequestFiles: async () => [
        { filename: 'backend/controllers/eventController.js' },
        { filename: 'backend/tests/events.test.js' }
      ],
      listRepositoryLabels: async () => [
        { name: 'backend' },
        { name: 'testing' }
      ],
      addLabels: async (num, labels) => {
        addCalls += 1;
        for (const name of labels) {
          prLabels.push({ name });
        }
        return prLabels;
      }
    };

    const first = await handlePullRequestLabeling({
      client,
      dispatchPrNumber: 150
    });

    assert.equal(first.handled, true);
    assert.equal(first.action, 'labels_applied');
    assert.equal(first.linkedIssueNumber, 123);
    assert.deepEqual(fetchedIssueNumbers, [123]);
    assert.equal(addCalls, 1);
    // 'bug' already existed on PR as 'Bug', so case-insensitive dedupe skips it
    assert.deepEqual(first.inheritedLabels.sort(), ['backend', 'level 2', 'wocs']);
    assert.deepEqual(first.appliedLabels.sort(), ['backend', 'level 2', 'testing', 'wocs']);
    assert.ok(first.finalLabels.includes('good-pr'));
    assert.ok(first.finalLabels.includes('Bug'));
    assert.ok(first.finalLabels.includes('wocs'));
    assert.ok(first.finalLabels.includes('level 2'));
    assert.ok(first.finalLabels.includes('testing'));

    // Second run is strictly idempotent with zero addLabels calls
    const second = await handlePullRequestLabeling({
      client,
      dispatchPrNumber: 150
    });
    assert.equal(second.handled, true);
    assert.equal(second.action, 'no_new_labels_needed');
    assert.equal(addCalls, 1);
  });

  test('handles missing linked issue, PR-as-linked-issue, and contradictory WOCS difficulty labels without silently choosing one', async () => {
    // 1. Linked reference is another PR -> does not inherit from PR, still runs file labeler
    const prRefLabels = [];
    const prRefClient = {
      getPullRequest: async () => ({
        number: 70,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'dev', type: 'User' },
        body: 'Closes #12',
        labels: prRefLabels
      }),
      getIssue: async () => ({
        number: 12,
        pull_request: { url: 'https://api.github.com/repos/TGW-Innovators/EventBuddy-TGW/pulls/12' },
        labels: [{ name: 'wocs' }, { name: 'level 1' }]
      }),
      listPullRequestFiles: async () => [{ filename: 'README.md' }],
      listRepositoryLabels: async () => [{ name: 'documentation' }],
      addLabels: async (_num, labels) => {
        for (const l of labels) prRefLabels.push({ name: l });
      }
    };

    const prRefRes = await handlePullRequestLabeling({ client: prRefClient, dispatchPrNumber: 70 });
    assert.deepEqual(prRefRes.appliedLabels, ['documentation']);
    assert.ok(!prRefRes.finalLabels.includes('wocs'));
    assert.ok(prRefRes.warnings.some((w) => w.includes('is a pull request')));

    // 2. Linked issue missing (404) -> warns cleanly, does not crash or invent labels
    const missingPrLabels = [];
    const missingIssueClient = {
      getPullRequest: async () => ({
        number: 71,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'dev', type: 'User' },
        body: 'Fixes #9999',
        labels: missingPrLabels
      }),
      getIssue: async () => {
        const err = new Error('HTTP 404 Not Found');
        err.status = 404;
        throw err;
      },
      listPullRequestFiles: async () => [{ filename: 'backend/server.js' }],
      listRepositoryLabels: async () => [{ name: 'backend' }],
      addLabels: async (_num, labels) => {
        for (const l of labels) missingPrLabels.push({ name: l });
      }
    };

    const missingRes = await handlePullRequestLabeling({ client: missingIssueClient, dispatchPrNumber: 71 });
    assert.deepEqual(missingRes.appliedLabels, ['backend']);
    assert.ok(missingRes.warnings.some((w) => w.includes('could not be found')));

    // 3. Linked issue has contradictory WOCS difficulty levels -> refuses to silently select one
    const conflictPrLabels = [];
    const conflictClient = {
      getPullRequest: async () => ({
        number: 72,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'dev', type: 'User' },
        body: 'Resolves #200',
        labels: conflictPrLabels
      }),
      getIssue: async () => ({
        number: 200,
        state: 'open',
        labels: [{ name: 'bug' }, { name: 'wocs' }, { name: 'level 1' }, { name: 'level 3' }]
      }),
      listPullRequestFiles: async () => [],
      addLabels: async (_num, labels) => {
        for (const l of labels) conflictPrLabels.push({ name: l });
      }
    };

    const conflictRes = await handlePullRequestLabeling({ client: conflictClient, dispatchPrNumber: 72 });
    assert.deepEqual(conflictRes.conflictingWocsLevels, ['level 1', 'level 3']);
    assert.deepEqual(conflictRes.appliedLabels.sort(), ['bug', 'wocs']);
    assert.ok(!conflictRes.finalLabels.includes('level 1'));
    assert.ok(!conflictRes.finalLabels.includes('level 3'));
    assert.ok(conflictRes.warnings.some((w) => w.includes('contradictory WOCS difficulty labels')));

    // 4. PR already has a different WOCS difficulty label -> preserves existing PR level cleanly
    const overridePrLabels = [{ name: 'wocs' }, { name: 'level 3' }];
    const overrideClient = {
      getPullRequest: async () => ({
        number: 73,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'dev', type: 'User' },
        body: 'Closes #201',
        labels: overridePrLabels
      }),
      getIssue: async () => ({
        number: 201,
        state: 'open',
        labels: [{ name: 'wocs' }, { name: 'level 2' }, { name: 'security' }]
      }),
      listPullRequestFiles: async () => [],
      addLabels: async (_num, labels) => {
        for (const l of labels) overridePrLabels.push({ name: l });
      }
    };

    const overrideRes = await handlePullRequestLabeling({ client: overrideClient, dispatchPrNumber: 73 });
    assert.deepEqual(overrideRes.appliedLabels, ['security']);
    assert.ok(overrideRes.finalLabels.includes('level 3'));
    assert.ok(!overrideRes.finalLabels.includes('level 2'));
    assert.ok(overrideRes.warnings.some((w) => w.includes('Preserved existing PR difficulty label')));
  });

  test('excludes bot PRs and surfaces HTTP 403 permission failures transparently', async () => {
    const botClient = {
      getPullRequest: async () => ({
        number: 3,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'dependabot[bot]', type: 'Bot' },
        labels: []
      })
    };

    const botRes = await handlePullRequestLabeling({ client: botClient, dispatchPrNumber: 3 });
    assert.equal(botRes.handled, false);
    assert.equal(botRes.action, 'skipped_bot_author');

    const deniedClient = {
      getPullRequest: async () => ({
        number: 22,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'human-user', type: 'User' },
        labels: []
      }),
      listPullRequestFiles: async () => [{ filename: 'frontend/src/App.jsx' }],
      listRepositoryLabels: async () => [{ name: 'frontend' }],
      addLabels: async () => {
        const err = new Error('GitHub API POST /issues/22/labels failed with HTTP 403: Resource not accessible by integration');
        err.status = 403;
        throw err;
      }
    };

    await assert.rejects(
      () => handlePullRequestLabeling({ client: deniedClient, dispatchPrNumber: 22 }),
      /HTTP 403.*Workflow permissions/i
    );
  });

  test('filters administrative labels from linked-issue propagation, warns on malformed closing refs, and dispatches policy checks only when labels change', async () => {
    const dispatches = [];
    const prLabels = [];
    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async () => ({
        number: 88,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'dev', type: 'User' },
        body: 'Fixes #250',
        labels: prLabels
      }),
      getIssue: async () => ({
        number: 250,
        state: 'open',
        labels: [
          { name: 'wocs' },
          { name: 'level 2' },
          { name: 'good first issue' },
          { name: 'help wanted' },
          { name: 'wontfix' },
          { name: 'duplicate' },
          { name: 'good-pr' },
          { name: 'bug' }
        ]
      }),
      listPullRequestFiles: async () => [{ filename: 'README.md' }],
      listRepositoryLabels: async () => [{ name: 'documentation' }],
      addLabels: async (_num, labels) => {
        for (const l of labels) prLabels.push({ name: l });
      },
      dispatchWorkflow: async (workflowFile, ref, inputs) => {
        dispatches.push({ workflowFile, ref, inputs });
        return null;
      }
    };

    const res = await handlePullRequestLabeling({ client, dispatchPrNumber: 88 });
    assert.equal(res.action, 'labels_applied');
    assert.deepEqual(res.appliedLabels.sort(), ['bug', 'documentation', 'level 2', 'wocs']);
    for (const adminLabel of ['good first issue', 'help wanted', 'wontfix', 'duplicate', 'good-pr']) {
      assert.ok(!res.finalLabels.includes(adminLabel), `Must not propagate ${adminLabel}`);
    }
    assert.deepEqual(
      dispatches.map((d) => d.workflowFile).sort(),
      ['pull-request-label-check.yml', 'pull-request-policy.yml']
    );

    // Second run: no_new_labels_needed must NOT dispatch workflows (prevents loop)
    dispatches.length = 0;
    const second = await handlePullRequestLabeling({ client, dispatchPrNumber: 88 });
    assert.equal(second.action, 'no_new_labels_needed');
    assert.equal(dispatches.length, 0);

    // Malformed closing ref emits clear warning
    const malformedClient = {
      getPullRequest: async () => ({
        number: 89,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'dev', type: 'User' },
        body: 'Fixes #abc',
        labels: [{ name: 'documentation' }]
      }),
      listPullRequestFiles: async () => [{ filename: 'README.md' }],
      listRepositoryLabels: async () => [{ name: 'documentation' }]
    };
    const malRes = await handlePullRequestLabeling({ client: malformedClient, dispatchPrNumber: 89 });
    assert.equal(malRes.linkedIssueStatus, 'malformed');
    assert.ok(malRes.warnings.some((w) => w.includes('malformed closing issue reference')));
  });

  test('skips linked-issue label inheritance from any issue when multiple closing references exist while still applying file category labels', async () => {
    const prLabels = [];
    const fetchedIssues = [];

    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      getPullRequest: async () => ({
        number: 155,
        state: 'open',
        base: { ref: 'main' },
        user: { login: 'contributor-a', type: 'User' },
        body: 'Fixes #123\nResolves #456',
        labels: prLabels
      }),
      getIssue: async (num) => {
        fetchedIssues.push(num);
        if (num === 123) {
          return { number: 123, state: 'open', labels: [{ name: 'wocs' }, { name: 'level 2' }, { name: 'bug' }] };
        }
        return { number: 456, state: 'open', labels: [{ name: 'enhancement' }, { name: 'security' }] };
      },
      listPullRequestFiles: async () => [
        { filename: 'backend/routes/events.js' },
        { filename: 'backend/tests/events.test.js' }
      ],
      listRepositoryLabels: async () => [
        { name: 'backend' },
        { name: 'testing' }
      ],
      addLabels: async (_num, labels) => {
        for (const name of labels) {
          prLabels.push({ name });
        }
        return prLabels;
      }
    };

    const res = await handlePullRequestLabeling({ client, dispatchPrNumber: 155 });
    assert.equal(res.handled, true);
    assert.equal(res.action, 'labels_applied');
    assert.equal(res.linkedIssueNumber, null);
    assert.equal(res.linkedIssueStatus, 'ambiguous_multiple');
    assert.deepEqual(fetchedIssues, []);
    assert.deepEqual(res.inheritedLabels, []);
    assert.deepEqual(res.appliedLabels.sort(), ['backend', 'testing']);
    for (const excluded of ['wocs', 'level 2', 'bug', 'enhancement', 'security']) {
      assert.ok(!res.finalLabels.includes(excluded), `Must not inherit '${excluded}' on multiple linked issues`);
    }
    assert.ok(res.warnings.some((w) => w.includes('links multiple issues (#123, #456)') && w.includes('ambiguity')));
  });
});
