/**
 * Shared method-aware bounded retry/backoff and marker-reconciliation helpers
 * for GitHub REST API calls.
 *
 * Retry policy:
 * - Safe read methods (GET, HEAD): bounded retries allowed on transient network errors,
 *   408 Request Timeout, 429 Too Many Requests, 5xx responses, primary rate limits
 *   (`X-RateLimit-Remaining: 0`), and identifiable secondary rate-limit 403 responses.
 * - Mutating methods (POST, PATCH, PUT, DELETE): NEVER retried automatically by default.
 *   Specific demonstrably idempotent writes (e.g., additive label application or exact
 *   comment-body replacement) must opt in explicitly via `{ idempotent: true }`.
 * - Permanent client/authorization errors (ordinary 401/403/404/422) are never retried.
 * - Server-requested Retry-After and X-RateLimit-Reset durations are respected in full
 *   without truncating below the requested waiting period.
 */

const TRANSIENT_STATUS_CODES = new Set([408, 429]);
const SAFE_READ_METHODS = new Set(['GET', 'HEAD']);

/**
 * GitHub REST API documented minimum wait when a secondary rate limit triggers
 * without supplying an explicit Retry-After header (60 seconds).
 */
export const DEFAULT_SECONDARY_RATE_LIMIT_WAIT_MS = 60_000;

/**
 * Determines whether an HTTP status code is transient and eligible for bounded retry.
 */
export function isTransientHttpStatus(status) {
  return TRANSIENT_STATUS_CODES.has(status) || (status >= 500 && status <= 599);
}

/**
 * Determines whether an HTTP request method is eligible for automatic retry under the given options.
 */
export function isMethodRetryAllowed(method = 'GET', retryOptions = {}) {
  const normalizedMethod = String(method || 'GET').toUpperCase();
  if (SAFE_READ_METHODS.has(normalizedMethod)) {
    return retryOptions.idempotent !== false;
  }
  return retryOptions.idempotent === true;
}

/**
 * Determines whether an error thrown during a marker-guarded write represents an ambiguous
 * network/timeout failure or transient server/rate-limit response (where server state
 * may or may not have persisted), vs. a permanent 4xx client/authorization failure.
 */
export function isAmbiguousOrTransientWriteError(err) {
  if (!err) return false;
  if (typeof err.status === 'number') {
    return isTransientHttpStatus(err.status);
  }
  const msg = String(err.message || err);
  const statusMatch = msg.match(/\b(?:HTTP|GitHub API error|status[:=]?)\s*(\d{3})\b/i);
  if (statusMatch) {
    const parsedStatus = parseInt(statusMatch[1], 10);
    return isTransientHttpStatus(parsedStatus);
  }
  return true;
}

function getHeader(res, headerName) {
  if (!res?.headers) return null;
  if (typeof res.headers.get === 'function') {
    return res.headers.get(headerName);
  }
  const targetLower = headerName.toLowerCase();
  for (const [k, v] of Object.entries(res.headers)) {
    if (k.toLowerCase() === targetLower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return null;
}

function parseRetryAfterMs(retryAfterHeader, nowMs) {
  if (retryAfterHeader === null || retryAfterHeader === undefined) return null;
  const trimmed = String(retryAfterHeader).trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.ceil(Number(trimmed) * 1000));
  }

  const targetDateMs = Date.parse(trimmed);
  if (!Number.isNaN(targetDateMs)) {
    return Math.max(0, targetDateMs - nowMs);
  }
  return null;
}

function parseRateLimitResetWaitMs(resetHeader, nowMs) {
  if (resetHeader === null || resetHeader === undefined) return null;
  const trimmed = String(resetHeader).trim();
  if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const resetEpochSec = Number(trimmed);
  if (Number.isNaN(resetEpochSec)) return null;
  return Math.max(0, Math.ceil(resetEpochSec * 1000 - nowMs));
}

async function readResponseTextSafe(res) {
  if (!res) return '';
  try {
    if (typeof res.clone === 'function') {
      return await res.clone().text();
    }
    if (typeof res.text === 'function') {
      return await res.text();
    }
    if (typeof res.json === 'function') {
      const obj = await res.json();
      return JSON.stringify(obj);
    }
  } catch {
    return '';
  }
  return '';
}

async function classifyRateLimitOrTransient(res, retryOptions = {}, nextSecondaryAttempt = 1) {
  if (!res || res.ok) {
    return { retryable: false, waitMs: 0, isUnheadedSecondary: false };
  }

  const nowMs = typeof retryOptions.nowFn === 'function' ? retryOptions.nowFn() : Date.now();
  const status = res.status;
  const retryAfterMs = parseRetryAfterMs(getHeader(res, 'retry-after'), nowMs);
  const remainingHeader = getHeader(res, 'x-ratelimit-remaining');
  const resetWaitMs = parseRateLimitResetWaitMs(getHeader(res, 'x-ratelimit-reset'), nowMs);
  const isRateLimitStatus = status === 403 || status === 429;
  const isPrimaryExhausted =
    isRateLimitStatus &&
    remainingHeader !== null &&
    String(remainingHeader).trim() === '0';
  const hasServerWait =
    retryAfterMs !== null || (isPrimaryExhausted && resetWaitMs !== null);
  const serverWaitMs = Math.max(
    retryAfterMs ?? 0,
    isPrimaryExhausted && resetWaitMs !== null ? resetWaitMs : 0
  );
  const baseSecondaryWaitMs =
    retryOptions.secondaryRateLimitWaitMs ?? DEFAULT_SECONDARY_RATE_LIMIT_WAIT_MS;
  const secondaryFallbackMs = baseSecondaryWaitMs * (2 ** (nextSecondaryAttempt - 1));

  if (status === 403) {
    // 1. Primary reset and/or Retry-After constraint present
    if (hasServerWait) {
      return { retryable: true, waitMs: serverWaitMs, isUnheadedSecondary: false };
    }
    // 2. Primary exhausted without reset header
    if (isPrimaryExhausted) {
      return { retryable: true, waitMs: secondaryFallbackMs, isUnheadedSecondary: true };
    }
    // 3. Secondary rate limit signaled in GitHub error payload without Retry-After
    const bodyText = await readResponseTextSafe(res);
    if (/secondary rate limit|abuse detection/i.test(bodyText)) {
      return {
        retryable: true,
        waitMs: secondaryFallbackMs,
        isUnheadedSecondary: true
      };
    }
    // Ordinary permission-denied / authorization 403 -> never retry
    return { retryable: false, waitMs: 0, isUnheadedSecondary: false };
  }

  if (status === 429) {
    if (hasServerWait) {
      return { retryable: true, waitMs: serverWaitMs, isUnheadedSecondary: false };
    }
    // HTTP 429 without Retry-After and without an exhausted-primary reset constraint
    // represents a secondary rate limit requiring >= 60s exponential backoff.
    return {
      retryable: true,
      waitMs: secondaryFallbackMs,
      isUnheadedSecondary: true
    };
  }

  if (!isTransientHttpStatus(status)) {
    return { retryable: false, waitMs: 0, isUnheadedSecondary: false };
  }

  if (retryAfterMs !== null) {
    return { retryable: true, waitMs: retryAfterMs, isUnheadedSecondary: false };
  }

  return { retryable: true, waitMs: null, isUnheadedSecondary: false };
}

function hasReusableRequestResources(url, fetchOptions = {}) {
  if (typeof url !== 'string') {
    return false;
  }
  const body = fetchOptions?.body;
  if (body === undefined || body === null) {
    return true;
  }
  if (
    typeof body === 'string' ||
    body instanceof URLSearchParams ||
    ArrayBuffer.isView(body) ||
    body instanceof ArrayBuffer
  ) {
    return true;
  }
  return false;
}

function cloneAttemptOptions(fetchOptions = {}) {
  if (!fetchOptions || typeof fetchOptions !== 'object') {
    return {};
  }
  const cloned = { ...fetchOptions };
  if (fetchOptions.headers && !(fetchOptions.headers instanceof Headers)) {
    cloned.headers = { ...fetchOptions.headers };
  }
  return cloned;
}

function delay(ms) {
  if (!ms || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeExponentialFallbackMs(attempt, baseDelayMs, maxDelayMs) {
  if (baseDelayMs <= 0) {
    return 0;
  }
  return Math.min(baseDelayMs * (2 ** (attempt - 1)), maxDelayMs);
}

/**
 * Executes a fetch call with method-aware bounded retry/backoff and full rate-limit wait respect.
 */
export async function fetchWithRetry(fetchFn, url, fetchOptions = {}, retryOptions = {}) {
  const method = String(fetchOptions?.method || 'GET').toUpperCase();
  const reusable = hasReusableRequestResources(url, fetchOptions);
  const allowRetry = reusable && isMethodRetryAllowed(method, retryOptions);
  const maxAttempts = allowRetry ? Math.max(1, retryOptions.maxAttempts ?? 3) : 1;
  const defaultDelay = fetchFn === globalThis.fetch ? 500 : 0;
  const baseDelayMs = retryOptions.baseDelayMs ?? defaultDelay;
  const maxDelayMs = retryOptions.maxDelayMs ?? 5000;
  const sleepFn = typeof retryOptions.sleepFn === 'function' ? retryOptions.sleepFn : delay;

  let lastError = null;
  let secondaryAttemptCount = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchFn(url, cloneAttemptOptions(fetchOptions));
      if (allowRetry && res && !res.ok && attempt < maxAttempts) {
        const decision = await classifyRateLimitOrTransient(
          res,
          retryOptions,
          secondaryAttemptCount + 1
        );
        if (decision.retryable) {
          if (decision.isUnheadedSecondary) {
            secondaryAttemptCount += 1;
          }
          const waitMs =
            decision.waitMs !== null
              ? decision.waitMs
              : computeExponentialFallbackMs(attempt, baseDelayMs, maxDelayMs);
          await sleepFn(waitMs);
          continue;
        }
      }
      return res;
    } catch (err) {
      lastError = err;
      if (!allowRetry) {
        throw err;
      }
      if (err?.status && !isTransientHttpStatus(err.status)) {
        throw err;
      }
      if (attempt < maxAttempts) {
        const waitMs = computeExponentialFallbackMs(attempt, baseDelayMs, maxDelayMs);
        await sleepFn(waitMs);
        continue;
      }
    }
  }

  throw lastError;
}

/**
 * Lists and validates paginated comments for marker reconciliation.
 */
async function findTrustedMarkerComment({ client, issueNumber, marker, isTrustedComment, initialErr }) {
  const listFn = client?.listIssueComments || client?.listComments;
  if (typeof listFn !== 'function') {
    throw new Error(
      `Comment POST failed (${initialErr.message}) and client lacks comment listing method for reconciliation`
    );
  }

  let refreshedComments;
  try {
    refreshedComments = await listFn.call(client, issueNumber);
  } catch (lookupErr) {
    throw new Error(
      `Comment POST failed (${initialErr.message}) and reconciliation lookup failed (${lookupErr.message}); aborting without duplicate POST`
    );
  }

  if (!Array.isArray(refreshedComments)) {
    throw new Error(
      `Comment POST failed (${initialErr.message}) and reconciliation lookup returned malformed comments payload; aborting without duplicate POST`
    );
  }

  return (
    refreshedComments.find(
      (c) => isTrustedComment(c) && typeof c.body === 'string' && c.body.includes(marker)
    ) || null
  );
}

/**
 * Creates a marker-guarded comment safely, reconciling with existing comments before retrying
 * if the initial POST fails with an ambiguous network error or transient HTTP status.
 * Issues at most one recovery POST, and only when complete comment lookup confirms absence.
 * If the recovery POST also fails ambiguously, performs reconciliation only (no third POST).
 */
export async function createCommentWithMarkerReconciliation({
  client,
  issueNumber,
  body,
  marker,
  isTrustedComment
}) {
  try {
    const comment = await client.createComment(issueNumber, body);
    return { created: true, reconciled: false, comment };
  } catch (createErr) {
    if (!isAmbiguousOrTransientWriteError(createErr)) {
      throw createErr;
    }

    const existingAfterFirst = await findTrustedMarkerComment({
      client,
      issueNumber,
      marker,
      isTrustedComment,
      initialErr: createErr
    });
    if (existingAfterFirst) {
      return { created: false, reconciled: true, comment: existingAfterFirst };
    }

    try {
      const retriedComment = await client.createComment(issueNumber, body);
      return { created: true, reconciled: true, comment: retriedComment };
    } catch (recoveryErr) {
      if (!isAmbiguousOrTransientWriteError(recoveryErr)) {
        throw recoveryErr;
      }

      const existingAfterSecond = await findTrustedMarkerComment({
        client,
        issueNumber,
        marker,
        isTrustedComment,
        initialErr: recoveryErr
      });
      if (existingAfterSecond) {
        return { created: false, reconciled: true, comment: existingAfterSecond };
      }

      throw new Error(
        `Recovery comment POST failed (${recoveryErr.message}) and final reconciliation confirmed marker absent; aborting without additional POST`
      );
    }
  }
}
