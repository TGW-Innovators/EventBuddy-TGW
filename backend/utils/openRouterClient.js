const { OpenAI } = require("openai");

const openRouterKey = process.env.OPENROUTER_API_KEY;
const siteUrl = process.env.SITE_URL || "http://localhost:5173";

const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_COOLDOWN_MS = 60 * 1000;

const CIRCUIT_STATES = Object.freeze({
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
});

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const TRANSIENT_ERROR_CODES = new Set([
  "ECONNABORTED",
  "ETIMEDOUT",
  "TIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

/**
 * Only transient upstream failures should trip the breaker. 402 (billing) and
 * other 4xx responses are deterministic client/account problems, so retrying
 * or opening the circuit would not help.
 */
function isTransientUpstreamError(err) {
  if (!err) return false;

  const rawStatus = err.status ?? err.statusCode ?? err.response?.status;
  if (rawStatus !== undefined && rawStatus !== null && rawStatus !== "") {
    const status = Number(rawStatus);
    if (Number.isFinite(status)) {
      return status === 429 || status >= 500;
    }
  }

  if (typeof err.code === "string" && TRANSIENT_ERROR_CODES.has(err.code)) {
    return true;
  }

  // OpenAI SDK connection/timeout errors carry no HTTP status.
  return (
    err.name === "APIConnectionTimeoutError" ||
    err.name === "APIConnectionError"
  );
}

/**
 * Lightweight CLOSED -> OPEN -> HALF_OPEN circuit breaker protecting
 * OpenRouter calls from sustained upstream outages and rate-limit bursts.
 */
class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = positiveInteger(
      options.failureThreshold ?? process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD,
      DEFAULT_FAILURE_THRESHOLD
    );
    this.cooldownMs = positiveInteger(
      options.cooldownMs ?? process.env.OPENROUTER_CIRCUIT_COOLDOWN_MS,
      DEFAULT_COOLDOWN_MS
    );
    this.nowFn =
      typeof options.now === "function"
        ? options.now
        : typeof options.nowFn === "function"
          ? options.nowFn
          : () => Date.now();
    this.state = CIRCUIT_STATES.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.halfOpenProbeInFlight = false;
  }

  remainingCooldownMs() {
    if (this.state !== CIRCUIT_STATES.OPEN || this.openedAt === null) return 0;
    return Math.max(0, this.cooldownMs - (this.nowFn() - this.openedAt));
  }

  /**
   * Moves an OPEN breaker whose cooldown has elapsed into HALF_OPEN without
   * reserving the probe yet.
   */
  refreshState() {
    if (
      this.state === CIRCUIT_STATES.OPEN &&
      this.openedAt !== null &&
      this.nowFn() - this.openedAt >= this.cooldownMs
    ) {
      this.state = CIRCUIT_STATES.HALF_OPEN;
      this.halfOpenProbeInFlight = false;
    }
    return this.state;
  }

  isOpen() {
    return this.refreshState() === CIRCUIT_STATES.OPEN;
  }

  /**
   * True when requests should be rejected immediately: the breaker is OPEN
   * (cooldown still running) or a HALF_OPEN probe is already in flight.
   * Read-only: it never consumes the probe slot.
   */
  isBlocking() {
    const state = this.refreshState();
    return (
      state === CIRCUIT_STATES.OPEN ||
      (state === CIRCUIT_STATES.HALF_OPEN && this.halfOpenProbeInFlight)
    );
  }

  /**
   * Reserves permission for one request. In HALF_OPEN only a single probe is
   * allowed through; every other caller is rejected until it resolves.
   */
  tryAcquire() {
    const state = this.refreshState();
    if (state === CIRCUIT_STATES.CLOSED) return true;
    if (state === CIRCUIT_STATES.HALF_OPEN && !this.halfOpenProbeInFlight) {
      this.halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }

  recordSuccess() {
    this.state = CIRCUIT_STATES.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.halfOpenProbeInFlight = false;
  }

  recordFailure(err) {
    const state = this.refreshState();

    if (!isTransientUpstreamError(err)) {
      // A non-transient error from the half-open probe (for example a 400 or
      // 402) proves the upstream is reachable: close the breaker.
      if (state === CIRCUIT_STATES.HALF_OPEN) {
        this.recordSuccess();
      }
      return false;
    }

    if (state === CIRCUIT_STATES.HALF_OPEN) {
      this.state = CIRCUIT_STATES.OPEN;
      this.openedAt = this.nowFn();
      this.halfOpenProbeInFlight = false;
      return true;
    }

    if (state === CIRCUIT_STATES.OPEN) {
      this.halfOpenProbeInFlight = false;
      return false;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = CIRCUIT_STATES.OPEN;
      this.openedAt = this.nowFn();
      this.halfOpenProbeInFlight = false;
    }
    return true;
  }

  getState() {
    const state = this.refreshState();
    return {
      state,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAt,
      halfOpenProbeInFlight: this.halfOpenProbeInFlight,
      remainingCooldownMs:
        state === CIRCUIT_STATES.OPEN && this.openedAt !== null
          ? Math.max(0, this.cooldownMs - (this.nowFn() - this.openedAt))
          : 0,
    };
  }

  reset() {
    this.recordSuccess();
  }
}

// Configure standard OpenAI client wrapper pointing to OpenRouter
const openRouterClient = new OpenAI({
  apiKey: openRouterKey || "mock_key_if_not_present",
  baseURL: "https://openrouter.ai/api/v1",
  defaultHeaders: {
    "HTTP-Referer": siteUrl,
    "X-Title": "EventBuddy"
  }
});

const openRouterCircuitBreaker = new CircuitBreaker();

openRouterClient.circuitBreaker = openRouterCircuitBreaker;
openRouterClient.isCircuitOpen = () => openRouterCircuitBreaker.isBlocking();
openRouterClient.tryAcquireCircuitRequest = () => openRouterCircuitBreaker.tryAcquire();
openRouterClient.recordSuccess = () => openRouterCircuitBreaker.recordSuccess();
openRouterClient.recordFailure = (err) => openRouterCircuitBreaker.recordFailure(err);
openRouterClient.CircuitBreaker = CircuitBreaker;
openRouterClient.isTransientUpstreamError = isTransientUpstreamError;

module.exports = openRouterClient;
module.exports.CircuitBreaker = CircuitBreaker;
module.exports.CIRCUIT_STATES = CIRCUIT_STATES;
module.exports.isTransientUpstreamError = isTransientUpstreamError;
