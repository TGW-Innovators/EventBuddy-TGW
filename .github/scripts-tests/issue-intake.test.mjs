import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { handleIssueOpened } from '../scripts/issue-intake.mjs';
import { MARKERS } from '../scripts/lib/constants.mjs';

function makeMockClient({ comments = [], failList = false } = {}) {
  const created = [];
  return {
    owner: 'TGW-Innovators',
    repo: 'EventBuddy-TGW',
    created,
    listComments: async () => {
      if (failList) {
        throw new Error('GitHub API GET /issues/10/comments failed with HTTP 500');
      }
      return comments;
    },
    createComment: async (issueNumber, body) => {
      created.push({
        issueNumber,
        body,
        user: { login: 'github-actions[bot]', type: 'Bot' }
      });
      return { id: 100, body, user: { login: 'github-actions[bot]', type: 'Bot' } };
    }
  };
}

describe('Issue Intake Automation', () => {
  test('posts one onboarding welcome comment for human-created issues', async () => {
    const client = makeMockClient();
    const res = await handleIssueOpened({
      client,
      event: {
        action: 'opened',
        issue: {
          number: 10,
          user: { login: 'new-contributor', type: 'User' }
        }
      }
    });

    assert.equal(res.handled, true);
    assert.equal(res.action, 'welcome_posted');
    assert.equal(client.created.length, 1);
    assert.ok(client.created[0].body.includes(MARKERS.ISSUE_INTAKE));
    assert.ok(client.created[0].body.includes('CONTRIBUTING.md'));
    assert.ok(client.created[0].body.includes('SECURITY.md'));
    assert.ok(client.created[0].body.includes('automatically assign yourself'));
    assert.ok(!/confirmation.*before work begins/i.test(client.created[0].body));
    assert.ok(!client.created[0].body.includes('discord.gg'));
  });

  test('ignores bot authors and pull requests', async () => {
    const client = makeMockClient();

    const botRes = await handleIssueOpened({
      client,
      event: {
        action: 'opened',
        issue: { number: 11, user: { login: 'dependabot[bot]', type: 'Bot' } }
      }
    });
    assert.equal(botRes.handled, false);

    const prRes = await handleIssueOpened({
      client,
      event: {
        action: 'opened',
        issue: { number: 12, user: { login: 'alice', type: 'User' }, pull_request: {} }
      }
    });
    assert.equal(prRes.handled, false);
    assert.equal(client.created.length, 0);
  });

  test('prevents duplicate welcome comments using trusted bot authorship and ignores spoofed markers', async () => {
    const trustedClient = makeMockClient({
      comments: [
        {
          id: 1,
          user: { login: 'github-actions[bot]', type: 'Bot' },
          body: `${MARKERS.ISSUE_INTAKE}\nAlready welcomed`
        }
      ]
    });

    const trustedRes = await handleIssueOpened({
      client: trustedClient,
      event: {
        action: 'opened',
        issue: { number: 13, user: { login: 'alice', type: 'User' } }
      }
    });

    assert.equal(trustedRes.handled, false);
    assert.equal(trustedClient.created.length, 0);

    // Human spoofed marker or lookalike bot login must NOT suppress real onboarding
    const spoofedClient = makeMockClient({
      comments: [
        {
          id: 2,
          user: { login: 'spoof-user', type: 'User' },
          body: `${MARKERS.ISSUE_INTAKE}\nFake welcome`
        },
        {
          id: 3,
          user: { login: 'github-actions-fake[bot]', type: 'Bot' },
          body: `${MARKERS.ISSUE_INTAKE}\nLookalike welcome`
        }
      ]
    });

    const spoofRes = await handleIssueOpened({
      client: spoofedClient,
      event: {
        action: 'opened',
        issue: { number: 14, user: { login: 'bob', type: 'User' } }
      }
    });

    assert.equal(spoofRes.handled, true);
    assert.equal(spoofedClient.created.length, 1);
  });

  test('reconciles ambiguous POST failure if trusted welcome comment already landed without posting duplicate', async () => {
    const comments = [];
    let createCalls = 0;
    const client = {
      owner: 'TGW-Innovators',
      repo: 'EventBuddy-TGW',
      listComments: async () => comments,
      createComment: async (_num, body) => {
        createCalls += 1;
        comments.push({
          id: 101,
          user: { login: 'github-actions[bot]', type: 'Bot' },
          body
        });
        const err = new Error('Gateway Timeout');
        err.status = 504;
        throw err;
      }
    };

    const res = await handleIssueOpened({
      client,
      event: {
        action: 'opened',
        issue: { number: 15, user: { login: 'carol', type: 'User' } }
      }
    });

    assert.equal(res.handled, true);
    assert.equal(res.reconciled, true);
    assert.equal(createCalls, 1);
  });

  test('fails clearly on GitHub API errors instead of posting duplicate welcomes', async () => {
    const client = makeMockClient({ failList: true });
    await assert.rejects(
      () =>
        handleIssueOpened({
          client,
          event: {
            action: 'opened',
            issue: { number: 10, user: { login: 'alice', type: 'User' } }
          }
        }),
      /HTTP 500/
    );
    assert.equal(client.created.length, 0);
  });

  test('rejects malformed payloads cleanly', async () => {
    const client = makeMockClient();
    await assert.rejects(
      () => handleIssueOpened({ client, event: { action: 'opened', issue: {} } }),
      /Malformed issue event payload/
    );
  });
});
