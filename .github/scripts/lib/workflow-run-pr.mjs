/**
 * Verified Pull Request resolver for `workflow_run` automation events.
 * Supports same-repository PRs (`workflow_run.pull_requests`) and fork PRs
 * (where GitHub leaves `workflow_run.pull_requests` empty) by querying trusted
 * GitHub REST API metadata and strictly verifying head SHA alignment.
 */

import { fetchWithRetry } from './retry.mjs';

/**
 * Checks whether a candidate PR object matches the workflow run's head commit SHA
 * and optional repository/branch metadata.
 *
 * @param {object} pr
 * @param {object} run
 * @returns {boolean}
 */
function matchesWorkflowRunSha(pr, run) {
  if (!pr || !pr.number || !run?.head_sha) return false;
  if (pr.head?.sha !== run.head_sha) return false;

  if (run.head_repository?.full_name && pr.head?.repo?.full_name) {
    if (pr.head.repo.full_name !== run.head_repository.full_name) {
      return false;
    }
  }

  if (run.head_branch && pr.head?.ref) {
    if (pr.head.ref !== run.head_branch) {
      return false;
    }
  }

  return true;
}

async function githubGetJson(fetchFn, url, token) {
  const res = await fetchWithRetry(fetchFn, url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'eventbuddy-maintainer-automation'
    }
  });

  if (!res) {
    throw new Error(`No response received from GitHub API (${url})`);
  }

  if (!res.ok) {
    const errBody = await res.json?.().catch(() => null);
    const err = new Error(
      `GitHub API error HTTP ${res.status} querying ${url}${errBody ? `: ${JSON.stringify(errBody)}` : ''}`
    );
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  return { ok: true, status: res.status, data };
}

/**
 * Resolves the pull request associated with a `workflow_run` payload.
 * Never guesses a PR number when commit SHA correlation cannot be established.
 *
 * @param {object} params
 * @param {object} params.client - GitHub API client
 * @param {object} params.run - `event.workflow_run` payload
 * @param {typeof fetch} [params.fetchFn]
 * @param {string} [params.token]
 * @returns {Promise<{ verified: boolean, prNumber?: number, pr?: object, reason?: string }>}
 */
export async function resolvePullRequestFromWorkflowRun({
  client,
  run,
  fetchFn = globalThis.fetch,
  token = process.env.GITHUB_TOKEN
}) {
  if (!run || !run.id) {
    return { verified: false, reason: 'Malformed workflow_run payload: missing workflow_run.id' };
  }

  const headSha = run.head_sha;
  const candidate = Array.isArray(run.pull_requests) ? run.pull_requests[0] : null;

  if (candidate && candidate.number) {
    if (!headSha) {
      return {
        verified: false,
        reason: `workflow_run ${run.id} is missing head_sha to verify PR #${candidate.number}`
      };
    }

    let fetchedPr = null;
    if (typeof client?.getPullRequest === 'function') {
      fetchedPr = await client.getPullRequest(candidate.number);
    } else if (client?.owner && client?.repo && fetchFn && token) {
      const res = await githubGetJson(
        fetchFn,
        `https://api.github.com/repos/${client.owner}/${client.repo}/pulls/${candidate.number}`,
        token
      );
      fetchedPr = res.data;
    }

    if (fetchedPr && fetchedPr.head?.sha === headSha) {
      return { verified: true, prNumber: fetchedPr.number || candidate.number, pr: fetchedPr };
    }

    if (fetchedPr) {
      return {
        verified: false,
        reason: `Pull request #${candidate.number} head SHA (${fetchedPr.head?.sha || 'unknown'}) does not match workflow_run head_sha (${headSha})`
      };
    }
  }

  if (!headSha) {
    return {
      verified: false,
      reason: 'No associated pull request found in workflow_run metadata and workflow_run.head_sha is missing'
    };
  }

  const headRepoFull = run.head_repository?.full_name || '';
  const headOwner =
    run.head_repository?.owner?.login ||
    (headRepoFull.includes('/') ? headRepoFull.split('/')[0] : '');
  const headBranch = run.head_branch || '';
  const owner = client?.owner;
  const repo = client?.repo;

  if (headOwner && headBranch) {
    const headParam = `${headOwner}:${headBranch}`;
    let targeted = null;
    if (typeof client?.listPullRequests === 'function') {
      targeted = await client.listPullRequests({ state: 'open', head: headParam });
    } else if (owner && repo && fetchFn && token) {
      const url = `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(headParam)}&per_page=100`;
      const res = await githubGetJson(fetchFn, url, token);
      targeted = res.data;
    }

    if (targeted !== null) {
      if (!Array.isArray(targeted)) {
        throw new Error(`Malformed pull requests payload for head ${headParam}: expected array`);
      }
      const exactMatches = targeted.filter((pr) => matchesWorkflowRunSha(pr, run));
      if (exactMatches.length === 1) {
        return { verified: true, prNumber: exactMatches[0].number, pr: exactMatches[0] };
      }
      if (exactMatches.length > 1) {
        return {
          verified: false,
          reason: `Ambiguous pull request association: ${exactMatches.length} open PRs matched SHA ${headSha}`
        };
      }
    }
  }

  if (typeof client?.listPullRequests === 'function') {
    const allPrs = await client.listPullRequests({ state: 'all' });
    if (!Array.isArray(allPrs)) {
      throw new Error('Malformed pull requests payload returned by listPullRequests: expected array');
    }
    const exactMatches = allPrs.filter((pr) => matchesWorkflowRunSha(pr, run));
    if (exactMatches.length === 1) {
      return { verified: true, prNumber: exactMatches[0].number, pr: exactMatches[0] };
    }
    if (exactMatches.length > 1) {
      return {
        verified: false,
        reason: `Ambiguous pull request association: ${exactMatches.length} PRs matched SHA ${headSha}`
      };
    }
  } else if (owner && repo && fetchFn && token) {
    for (const state of ['open', 'closed']) {
      let page = 1;
      const perPage = 100;
      const matches = [];

      while (true) {
        const url = `https://api.github.com/repos/${owner}/${repo}/pulls?state=${state}&per_page=${perPage}&page=${page}`;
        const { data } = await githubGetJson(fetchFn, url, token);
        if (!Array.isArray(data)) {
          throw new Error(`Malformed pull requests payload on page ${page} (state=${state}): expected array`);
        }
        if (data.length === 0) break;
        for (const pr of data) {
          if (matchesWorkflowRunSha(pr, run)) matches.push(pr);
        }
        if (data.length < perPage) break;
        page += 1;
      }

      if (matches.length === 1) {
        return { verified: true, prNumber: matches[0].number, pr: matches[0] };
      }
      if (matches.length > 1) {
        return {
          verified: false,
          reason: `Ambiguous pull request association: ${matches.length} ${state} PRs matched SHA ${headSha}`
        };
      }
    }
  } else {
    return {
      verified: false,
      reason: `Cannot resolve fork PR for head_sha ${headSha}: client.listPullRequests unavailable`
    };
  }

  return {
    verified: false,
    reason: `No pull request found matching workflow_run head_sha ${headSha}`
  };
}
