const { OpenAI } = require("openai");

const openRouterKey = process.env.OPENROUTER_API_KEY;
const siteUrl = process.env.SITE_URL || "http://localhost:5173";

/**
 * Classifies whether an upstream OpenRouter/HTTP error is transient and
 * should trip or count toward the upstream circuit breaker.
 */
function isRetryableUpstreamError(err) {
  if (!err) return false;
  const status = err.status ?? err.statusCode ?? err.response?.status;
  if (status === 429 || (typeof status === "number" && status >= 500)) {
    return true;
  }
  const msg = String(err.message || "").toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("rate limit") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("timeout") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("502") ||
    msg.includes("503") ||
    msg.includes("504")
  );
}

/**
 * Simple closed / open / half-open circuit breaker protecting OpenRouter calls.
 */
class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold =
      Number.isInteger(options.failureThreshold) && options.failureThreshold > 0
        ? options.failureThreshold
        : 5;
    this.cooldownMs =
      Number.isInteger(options.cooldownMs) && options.cooldownMs > 0
        ? options.cooldownMs
        : 60_000;
    this.nowFn = options.nowFn || (() => Date.now());
    this.state = "closed"; // "closed" | "open" | "half_open"
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.halfOpenProbeInFlight = false;
  }

  canExecute() {
    if (this.state === "closed") return true;

    if (this.state === "open") {
      const elapsed = this.nowFn() - (this.openedAt ?? 0);
      if (elapsed >= this.cooldownMs) {
        this.state = "half_open";
        this.halfOpenProbeInFlight = true;
        return true;
      }
      return false;
    }

    // half_open: allow a single probe at a time
    if (!this.halfOpenProbeInFlight) {
      this.halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }

  remainingCooldownMs() {
    if (this.state !== "open" || this.openedAt === null) return 0;
    return Math.max(0, this.cooldownMs - (this.nowFn() - this.openedAt));
  }

  recordSuccess() {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.halfOpenProbeInFlight = false;
  }

  recordFailure(err) {
    // Only upstream/transient failures trip the circuit breaker; validation or
    // malformed-document errors should not block healthy submissions.
    if (err && !isRetryableUpstreamError(err)) {
      if (this.state === "half_open") {
        this.state = "closed";
        this.consecutiveFailures = 0;
        this.openedAt = null;
        this.halfOpenProbeInFlight = false;
      }
      return;
    }

    this.halfOpenProbeInFlight = false;
    if (this.state === "half_open") {
      this.state = "open";
      this.openedAt = this.nowFn();
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = "open";
      this.openedAt = this.nowFn();
    }
  }

  getState() {
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAt,
      remainingCooldownMs: this.remainingCooldownMs(),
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
    "X-Title": "EventBuddy",
  },
});

const openRouterCircuitBreaker = new CircuitBreaker();

openRouterClient.CircuitBreaker = CircuitBreaker;
openRouterClient.circuitBreaker = openRouterCircuitBreaker;
openRouterClient.isRetryableUpstreamError = isRetryableUpstreamError;

module.exports = openRouterClient;
