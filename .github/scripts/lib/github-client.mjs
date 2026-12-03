/**
 * Minimal, fail-closed GitHub REST API client using Node.js native fetch
 * with bounded transient retries on safe GETs / explicit idempotent writes
 * and complete pagination across all collection endpoints.
 */

import { WOCS_PROGRAM_LABEL } from './constants.mjs';
import { fetchWithRetry } from './retry.mjs';

const GITHUB_API_BASE = 'https://api.github.com';
const USER_AGENT = 'eventbuddy-github-automation';

/**
 * Parses a Fetch Response body strictly, failing closed on malformed JSON.
 */
async function readResponsePayload(res, path, { isOk }) {
  if (res.status === 204) {
    return { data: null, text: '' };
  }

  if (typeof res.text === 'function') {
    const text = await res.text();
    if (!text) {
      if (isOk) {
        throw new Error(`Invalid GitHub API response for ${path} (HTTP ${res.status ?? 'unknown'}): empty JSON body`);
      }
      return { data: null, text: '' };
    }
    try {
      return { data: JSON.parse(text), text };
    } catch (parseErr) {
      if (isOk) {
        const err = new Error(
          `Failed to parse JSON response from ${path} (HTTP ${res.status ?? 'unknown'}): ${parseErr.message}`
        );
        err.status = res.status;
        err.cause = parseErr;
        throw err;
      }
      return { data: null, text };
    }
  }

  if (typeof res.json === 'function') {
    try {
      const data = await res.json();
      return { data, text: data !== null && data !== undefined ? JSON.stringify(data) : '' };
    } catch (parseErr) {
      if (isOk) {
        const err = new Error(
          `Failed to parse JSON response from ${path} (HTTP ${res.status ?? 'unknown'}): ${parseErr.message}`
        );
        err.status = res.status;
        err.cause = parseErr;
        throw err;
      }
      return { data: null, text: '' };
    }
  }

  if (isOk) {
    throw new Error(
      `Invalid GitHub API response for ${path} (HTTP ${res.status ?? 'unknown'}): missing JSON body parser`
    );
  }
  return { data: null, text: '' };
}

/**
 * Creates a GitHub API client bound to a repository and token.
 *
 * @param {string} token
 * @param {string} repository - "owner/repo"
 * @param {typeof fetch} [fetchImpl]
 * @param {object} [clientOptions]
 */
export function createGitHubClient(
  token,
  repository,
  fetchImpl = globalThis.fetch,
  clientOptions = {}
) {
  if (!token) {
    throw new Error('GITHUB_TOKEN is required to initialize GitHub API client.');
  }
  if (!repository || !repository.includes('/')) {
    throw new Error(`Invalid GITHUB_REPOSITORY format: "${repository}"`);
  }

  const [owner, repo] = repository.split('/');

  async function request(method, path, body = undefined, retryOptions = {}) {
    const url = path.startsWith('http')
      ? path
      : `${GITHUB_API_BASE}/repos/${owner}/${repo}${path}`;

    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': USER_AGENT
    };

    const options = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    const res = await fetchWithRetry(fetchImpl, url, options, {
      ...clientOptions,
      ...retryOptions
    });

    if (!res) {
      throw new Error(`GitHub API ${method} ${path} returned no response object`);
    }

    if (res.status === 204) {
      return null;
    }

    if (!res.ok) {
      const { data, text } = await readResponsePayload(res, path, { isOk: false });
      const apiMsg =
        data && typeof data === 'object' && data.message
          ? data.message
          : text || res.statusText || 'Unknown error';
      const acceptedPerms = res.headers?.get?.('x-accepted-github-permissions');
      const requestId = res.headers?.get?.('x-github-request-id');
      const headerDetails = [
        acceptedPerms ? `accepted-permissions: ${acceptedPerms}` : null,
        requestId ? `request-id: ${requestId}` : null
      ]
        .filter(Boolean)
        .join(', ');
      const err = new Error(
        `GitHub API ${method} ${path} failed with HTTP ${res.status}: ${apiMsg}${headerDetails ? ` [${headerDetails}]` : ''}`
      );
      err.status = res.status;
      err.data = data;
      throw err;
    }

    const { data } = await readResponsePayload(res, path, { isOk: true });
    return data;
  }

  /**
   * Shared fail-closed pagination helper for GitHub REST array endpoints.
   * Rejects non-array payloads, parse failures, and incomplete subsequent pages.
   */
  async function paginateCollection({ contextLabel, buildPath, filterItem = null, perPage = 100 }) {
    const collected = [];
    let page = 1;

    while (true) {
      let items;
      try {
        items = await request('GET', buildPath(page, perPage));
      } catch (err) {
        const wrapped = new Error(`Failed to query ${contextLabel} on page ${page}: ${err.message}`);
        wrapped.status = err.status;
        wrapped.cause = err;
        throw wrapped;
      }

      if (!Array.isArray(items)) {
        const receivedType = items === null ? 'null' : typeof items;
        throw new Error(
          `Malformed ${contextLabel} payload on page ${page}: expected array, received ${receivedType}`
        );
      }

      if (items.length === 0) {
        break;
      }

      for (const item of items) {
        if (!filterItem || filterItem(item)) {
          collected.push(item);
        }
      }

      if (items.length < perPage) {
        break;
      }
      page += 1;
    }

    return collected;
  }

  async function listComments(issueNumber) {
    return paginateCollection({
      contextLabel: `comments for #${issueNumber}`,
      buildPath: (page, perPage) =>
        `/issues/${issueNumber}/comments?per_page=${perPage}&page=${page}`
    });
  }

  return {
    owner,
    repo,
    request,
    getIssue: (issueNumber) => request('GET', `/issues/${issueNumber}`),
    getPullRequest: (prNumber) => request('GET', `/pulls/${prNumber}`),
    listPullRequests: async ({ state = 'open', head = undefined } = {}) => {
      return paginateCollection({
        contextLabel: 'pull requests',
        buildPath: (page, perPage) => {
          const params = new URLSearchParams({
            state,
            per_page: String(perPage),
            page: String(page)
          });
          if (head) params.set('head', head);
          return `/pulls?${params.toString()}`;
        }
      });
    },
    listPullRequestFiles: async (prNumber) =>
      paginateCollection({
        contextLabel: `files for PR #${prNumber}`,
        buildPath: (page, perPage) =>
          `/pulls/${prNumber}/files?per_page=${perPage}&page=${page}`
      }),
    listPullRequestReviews: async (prNumber) =>
      paginateCollection({
        contextLabel: `reviews for PR #${prNumber}`,
        buildPath: (page, perPage) =>
          `/pulls/${prNumber}/reviews?per_page=${perPage}&page=${page}`
      }),
    requestReviewers: (prNumber, reviewers) =>
      request('POST', `/pulls/${prNumber}/requested_reviewers`, { reviewers }),
    listRepositoryLabels: async () =>
      paginateCollection({
        contextLabel: 'repository labels',
        buildPath: (page, perPage) =>
          `/labels?per_page=${perPage}&page=${page}`
      }),
    createLabel: ({ name, color, description }) =>
      request('POST', '/labels', { name, color, description }),
    listComments,
    listIssueComments: listComments,
    listIssueEvents: async (issueNumber) =>
      paginateCollection({
        contextLabel: `events for issue #${issueNumber}`,
        buildPath: (page, perPage) =>
          `/issues/${issueNumber}/events?per_page=${perPage}&page=${page}`
      }),
    listOpenWocsIssues: async () =>
      paginateCollection({
        contextLabel: 'open WOCS issues',
        buildPath: (page, perPage) =>
          `/issues?state=open&labels=${encodeURIComponent(WOCS_PROGRAM_LABEL)}&per_page=${perPage}&page=${page}`,
        filterItem: (item) => !item?.pull_request
      }),
    listOpenWocsIssuesForAssignee: async (username) =>
      paginateCollection({
        contextLabel: `open issues for @${username}`,
        buildPath: (page, perPage) =>
          `/issues?state=open&assignee=${encodeURIComponent(username)}&per_page=${perPage}&page=${page}`,
        filterItem: (item) => {
          if (item?.pull_request) return false;
          const labels = Array.isArray(item?.labels) ? item.labels : [];
          return labels.some(
            (l) => (typeof l === 'string' ? l : l?.name || '').toLowerCase() === WOCS_PROGRAM_LABEL
          );
        }
      }),
    createComment: (issueNumber, body) =>
      request('POST', `/issues/${issueNumber}/comments`, { body }),
    updateComment: (commentId, body) =>
      request('PATCH', `/issues/comments/${commentId}`, { body }, { idempotent: true }),
    addAssignees: (issueNumber, assignees) =>
      request('POST', `/issues/${issueNumber}/assignees`, { assignees }),
    removeAssignees: (issueNumber, assignees) =>
      request('DELETE', `/issues/${issueNumber}/assignees`, { assignees }),
    addLabels: (issueNumber, labels) =>
      request('POST', `/issues/${issueNumber}/labels`, { labels }, { idempotent: true }),
    removeLabel: async (issueNumber, labelName) => {
      try {
        return await request(
          'DELETE',
          `/issues/${issueNumber}/labels/${encodeURIComponent(labelName)}`
        );
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },
    getCollaboratorPermission: async (username) => {
      try {
        const data = await request(
          'GET',
          `/collaborators/${encodeURIComponent(username)}/permission`
        );
        if (!data || typeof data !== 'object') {
          throw new Error(`Malformed collaborator permission payload for @${username}`);
        }
        return {
          ...data,
          permission: data.permission || data.role_name || 'none'
        };
      } catch (err) {
        if (err.status === 404) {
          return { permission: 'none' };
        }
        throw err;
      }
    },
    dispatchWorkflow: (workflowId, ref, inputs = {}) => {
      if (!workflowId || typeof workflowId !== 'string' || !workflowId.trim()) {
        throw new Error('Workflow ID or filename is required for dispatchWorkflow.');
      }
      if (!ref || typeof ref !== 'string' || !ref.trim()) {
        throw new Error('Git ref is required for dispatchWorkflow.');
      }
      if (inputs !== null && (typeof inputs !== 'object' || Array.isArray(inputs))) {
        throw new Error('Workflow dispatch inputs must be a plain key/value object.');
      }
      const serializedInputs = Object.fromEntries(
        Object.entries(inputs || {}).map(([key, value]) => [key, String(value)])
      );
      return request(
        'POST',
        `/actions/workflows/${encodeURIComponent(workflowId.trim())}/dispatches`,
        { ref: ref.trim(), inputs: serializedInputs }
      );
    },
    listWorkflowRunJobs: async (runId) => {
      const allJobs = [];
      let page = 1;
      const perPage = 100;
      while (true) {
        const res = await request(
          'GET',
          `/actions/runs/${runId}/jobs?per_page=${perPage}&page=${page}`
        );
        const jobs = Array.isArray(res?.jobs) ? res.jobs : null;
        if (!jobs) {
          throw new Error(
            `Malformed jobs payload for workflow run ${runId}`
          );
        }
        allJobs.push(...jobs);
        if (jobs.length < perPage || allJobs.length >= (res.total_count || 0)) {
          break;
        }
        page += 1;
      }
      return allJobs;
    }
  };
}
