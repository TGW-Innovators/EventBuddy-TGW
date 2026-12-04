import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePullRequestPolicy } from '../scripts/pr-policy.mjs';

const VALID_PR_BODY = `
## Description
Implements unit tests for Form model validation.

Closes #42

## Summary of Changes
Added schema enum and required-field coverage.

## Testing & Verification
Executed \`npm test\` in backend/. All tests pass.
`;

function makePolicyClient({ pr = {}, issues = {} } = {}) {
  return {
    getPullRequest: async (num) => ({
      number: num,
      draft: false,
      base: { ref: 'main' },
      user: { login: 'contributor-a' },
      body: VALID_PR_BODY,
      labels: [],
      ...pr
    }),
    getIssue: async (num) => {
      if (!issues[num]) {
        throw new Error(`HTTP 404 Issue #${num} not found`);
      }
      return issues[num];
    }
  };
}

describe('Pull Request Policy Validator', () => {
  test('passes valid non-WOCS PR targeting main with assigned open issue', async () => {
    const client = makePolicyClient({
      issues: {
        42: {
          number: 42,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'documentation' }]
        }
      }
    });

    const result = await validatePullRequestPolicy({ client, prNumber: 10 });
    assert.equal(result.ok, true);
    assert.equal(result.isWocs, false);
    assert.equal(result.errors.length, 0);
  });

  test('rejects PR targeting non-main branch, closed issue, PR-as-issue, or unassigned author', async () => {
    const client = makePolicyClient({
      pr: { base: { ref: 'feature-branch' }, user: { login: 'wrong-author' } },
      issues: {
        42: {
          number: 42,
          state: 'closed',
          assignees: [{ login: 'contributor-a' }],
          labels: []
        }
      }
    });

    const res = await validatePullRequestPolicy({ client, prNumber: 10 });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("must target 'main'")));
    assert.ok(res.errors.some((e) => e.includes("is 'closed'")));
    assert.ok(res.errors.some((e) => e.includes('not assigned to linked issue')));

    // Linked reference is another PR
    const prLinkClient = makePolicyClient({
      issues: {
        42: { number: 42, state: 'open', pull_request: { url: '...' }, assignees: [], labels: [] }
      }
    });
    const prLinkRes = await validatePullRequestPolicy({ client: prLinkClient, prNumber: 10 });
    assert.equal(prLinkRes.ok, false);
    assert.ok(prLinkRes.errors.some((e) => e.includes('is a pull request, not a GitHub issue')));
  });

  test('enforces exact WOCS + single difficulty label only on WOCS PRs', async () => {
    // Missing level label when linked issue carries 'wocs'
    const missingLevelClient = makePolicyClient({
      pr: { labels: [{ name: 'wocs' }] },
      issues: {
        42: {
          number: 42,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'wocs' }]
        }
      }
    });
    const missingRes = await validatePullRequestPolicy({ client: missingLevelClient, prNumber: 10 });
    assert.equal(missingRes.ok, false);
    assert.ok(missingRes.errors.some((e) => e.includes('missing a WOCS difficulty label')));

    // Conflicting level labels
    const conflictClient = makePolicyClient({
      pr: { labels: [{ name: 'wocs' }, { name: 'level 1' }, { name: 'level 2' }] },
      issues: {
        42: {
          number: 42,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'wocs' }]
        }
      }
    });
    const conflictRes = await validatePullRequestPolicy({ client: conflictClient, prNumber: 10 });
    assert.equal(conflictRes.ok, false);
    assert.ok(conflictRes.errors.some((e) => e.includes('Conflicting WOCS level labels')));

    // Valid WOCS PR
    const validWocsClient = makePolicyClient({
      pr: { labels: [{ name: 'wocs' }, { name: 'level 2' }] },
      issues: {
        42: {
          number: 42,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'wocs' }]
        }
      }
    });
    const okRes = await validatePullRequestPolicy({ client: validWocsClient, prNumber: 10 });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.isWocs, true);
  });

  test('rejects conflicting WOCS difficulty labels on the linked issue even when PR has a single level', async () => {
    const issueConflictClient = makePolicyClient({
      pr: { labels: [{ name: 'wocs' }, { name: 'level 3' }] },
      issues: {
        42: {
          number: 42,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'wocs' }, { name: 'level 1' }, { name: 'level 3' }]
        }
      }
    });

    const res = await validatePullRequestPolicy({ client: issueConflictClient, prNumber: 10 });
    assert.equal(res.ok, false);
    assert.equal(res.isWocs, true);
    assert.ok(
      res.errors.some((e) => e.includes('linked issue #42') && e.includes('level 1, level 3'))
    );

    const draftIssueConflictClient = makePolicyClient({
      pr: { draft: true, body: 'Closes #42 WIP', labels: [{ name: 'wocs' }, { name: 'level 2' }] },
      issues: {
        42: {
          number: 42,
          state: 'open',
          assignees: [{ login: 'contributor-a' }],
          labels: [{ name: 'wocs' }, { name: 'level 1' }, { name: 'level 2' }]
        }
      }
    });

    const draftRes = await validatePullRequestPolicy({ client: draftIssueConflictClient, prNumber: 10 });
    assert.equal(draftRes.ok, false);
    assert.ok(
      draftRes.errors.some((e) => e.includes('linked issue #42') && e.includes('level 1, level 2'))
    );
  });

  test('defers final review gates on draft PRs while rejecting conflicting labels', async () => {
    const draftClient = makePolicyClient({
      pr: { draft: true, body: 'WIP', labels: [] }
    });
    const draftRes = await validatePullRequestPolicy({ client: draftClient, prNumber: 10 });
    assert.equal(draftRes.ok, true);
    assert.equal(draftRes.isDraft, true);
    assert.ok(draftRes.warnings.length > 0);

    const conflictDraftClient = makePolicyClient({
      pr: { draft: true, body: 'WIP', labels: [{ name: 'level 1' }, { name: 'level 3' }] }
    });
    const conflictDraftRes = await validatePullRequestPolicy({ client: conflictDraftClient, prNumber: 10 });
    assert.equal(conflictDraftRes.ok, false);
  });

  test('allows dependabot[bot] PR targeting main without contributor issue, assignment, or template sections', async () => {
    const client = makePolicyClient({
      pr: {
        base: { ref: 'main' },
        user: { login: 'dependabot[bot]', type: 'Bot' },
        body: 'Bumps postcss from 8.5.16 to 8.5.34.',
        labels: [{ name: 'dependencies' }, { name: 'frontend' }]
      }
    });

    const res = await validatePullRequestPolicy({ client, prNumber: 21 });
    assert.equal(res.ok, true);
    assert.equal(res.isDependabot, true);
    assert.equal(res.isWocs, false);
    assert.equal(res.errors.length, 0);
  });

  test('rejects dependabot[bot] PR targeting a non-main branch', async () => {
    const client = makePolicyClient({
      pr: {
        base: { ref: 'develop' },
        user: { login: 'dependabot[bot]', type: 'Bot' },
        body: 'Bumps postcss from 8.5.16 to 8.5.34.',
        labels: [{ name: 'dependencies' }]
      }
    });

    const res = await validatePullRequestPolicy({ client, prNumber: 22 });
    assert.equal(res.ok, false);
    assert.equal(res.isDependabot, true);
    assert.ok(res.errors.some((e) => e.includes("must target 'main'")));
  });

  test('does not exempt arbitrary bot accounts or weaken human contributor enforcement', async () => {
    // 1. Arbitrary bot still fails without linked issue & sections
    const arbitraryBotClient = makePolicyClient({
      pr: {
        base: { ref: 'main' },
        user: { login: 'other-bot[bot]', type: 'Bot' },
        body: 'Automated bump without issue or template'
      }
    });
    const botRes = await validatePullRequestPolicy({ client: arbitraryBotClient, prNumber: 23 });
    assert.equal(botRes.ok, false);
    assert.ok(botRes.errors.some((e) => e.includes('must reference a valid linked issue')));

    // 2. Human PR without linked issue still fails
    const noIssueClient = makePolicyClient({
      pr: {
        body: `## Description\nFix stuff\n\n## Summary of Changes\nChanged code\n\n## Testing & Verification\nRan tests`
      }
    });
    const noIssueRes = await validatePullRequestPolicy({ client: noIssueClient, prNumber: 24 });
    assert.equal(noIssueRes.ok, false);
    assert.ok(noIssueRes.errors.some((e) => e.includes('must reference a valid linked issue')));

    // 3. Human PR with unassigned linked issue still fails
    const unassignedClient = makePolicyClient({
      pr: { user: { login: 'unassigned-dev' } },
      issues: {
        42: { number: 42, state: 'open', assignees: [{ login: 'someone-else' }], labels: [] }
      }
    });
    const unassignedRes = await validatePullRequestPolicy({ client: unassignedClient, prNumber: 25 });
    assert.equal(unassignedRes.ok, false);
    assert.ok(unassignedRes.errors.some((e) => e.includes('is not assigned to linked issue #42')));

    // 4. Human PR with incomplete required template sections still fails
    const incompleteSectionsClient = makePolicyClient({
      pr: {
        body: 'Fixes #42\n\n## Description\nValid description only.'
      },
      issues: {
        42: { number: 42, state: 'open', assignees: [{ login: 'contributor-a' }], labels: [] }
      }
    });
    const incompleteRes = await validatePullRequestPolicy({ client: incompleteSectionsClient, prNumber: 26 });
    assert.equal(incompleteRes.ok, false);
    assert.ok(incompleteRes.errors.some((e) => e.includes("Required PR template section 'Implementation / Changes Summary'")));
    assert.ok(incompleteRes.errors.some((e) => e.includes("Required PR template section 'Testing & Verification'")));
  });

  test('rejects dependabot[bot] PR carrying wocs, single difficulty, or conflicting difficulty labels', async () => {
    const wocsRes = await validatePullRequestPolicy({
      client: makePolicyClient({
        pr: {
          base: { ref: 'main' },
          user: { login: 'dependabot[bot]', type: 'Bot' },
          body: 'Bumps postcss.',
          labels: [{ name: 'dependencies' }, { name: 'wocs' }]
        }
      }),
      prNumber: 27
    });
    assert.equal(wocsRes.ok, false);
    assert.equal(wocsRes.isDependabot, true);
    assert.ok(wocsRes.errors.some((e) => e.includes('must not carry WOCS or difficulty labels')));

    const singleLevelRes = await validatePullRequestPolicy({
      client: makePolicyClient({
        pr: {
          base: { ref: 'main' },
          user: { login: 'dependabot[bot]', type: 'Bot' },
          body: 'Bumps postcss.',
          labels: [{ name: 'level 2' }]
        }
      }),
      prNumber: 28
    });
    assert.equal(singleLevelRes.ok, false);
    assert.equal(singleLevelRes.isDependabot, true);
    assert.ok(singleLevelRes.errors.some((e) => e.includes('must not carry WOCS or difficulty labels')));

    const conflictLevelRes = await validatePullRequestPolicy({
      client: makePolicyClient({
        pr: {
          base: { ref: 'main' },
          user: { login: 'dependabot[bot]', type: 'Bot' },
          body: 'Bumps postcss.',
          labels: [{ name: 'level 1' }, { name: 'level 3' }]
        }
      }),
      prNumber: 29
    });
    assert.equal(conflictLevelRes.ok, false);
    assert.equal(conflictLevelRes.isDependabot, true);
    assert.ok(conflictLevelRes.errors.some((e) => e.includes('Conflicting WOCS level labels')));
    assert.ok(conflictLevelRes.errors.some((e) => e.includes('must not carry WOCS or difficulty labels')));
  });
});
