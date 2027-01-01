process.env.NODE_ENV = "test";

const { test, describe, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const openRouterClient = require("../utils/openRouterClient");
const aiService = require("../utils/aiService");

const {
  CircuitBreaker,
  CIRCUIT_STATES,
  isTransientUpstreamError,
} = openRouterClient;

const originalCreate = openRouterClient.chat.completions.create;
const sharedBreaker = openRouterClient.circuitBreaker;
const originalBreakerOptions = {
  failureThreshold: sharedBreaker.failureThreshold,
  cooldownMs: sharedBreaker.cooldownMs,
};

const validEvaluation = {
  technicalScore: 9,
  designScore: 8,
  viabilityScore: 8,
  noveltyScore: 9,
  overallScore: 9,
  domain: "Web App",
  trackMatch: "Strong fit",
  summary: "A well-rounded project.",
  strengths: ["Clear architecture"],
  weaknesses: ["Limited testing"],
  shortlistRecommendation: true,
  shortlistReason: "High overall score.",
};

function validCompletion() {
  return {
    choices: [
      { message: { content: JSON.stringify(validEvaluation) } },
    ],
  };
}

function withEnv(values, fn) {
  const previous = {};
  for (const key of Object.keys(values)) {
    previous[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }

  try {
    return fn();
  } finally {
    for (const key of Object.keys(values)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

describe("CircuitBreaker", () => {
  test("opens after configured consecutive transient failures", () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 3,
      cooldownMs: 1000,
      now: () => 10_000,
    });

    breaker.recordFailure({ status: 429 });
    breaker.recordFailure({ status: 503 });
    assert.equal(breaker.getState().state, CIRCUIT_STATES.CLOSED);
    assert.equal(breaker.getState().consecutiveFailures, 2);

    breaker.recordFailure({ code: "ETIMEDOUT" });
    assert.equal(breaker.getState().state, CIRCUIT_STATES.OPEN);
    assert.equal(breaker.getState().consecutiveFailures, 3);
    assert.equal(breaker.getState().openedAt, 10_000);
    assert.equal(breaker.isOpen(), true);
    assert.equal(breaker.isBlocking(), true);
    assert.equal(breaker.tryAcquire(), false);
  });

  test("ignores 402 and other non-transient 4xx errors", () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 1000,
      now: () => 10_000,
    });

    breaker.recordFailure({ status: 402 });
    breaker.recordFailure({ status: 400 });
    breaker.recordFailure({ status: 404 });

    assert.equal(breaker.getState().state, CIRCUIT_STATES.CLOSED);
    assert.equal(breaker.getState().consecutiveFailures, 0);

    breaker.recordFailure({ status: 500 });
    assert.equal(breaker.getState().state, CIRCUIT_STATES.OPEN);
  });

  test("reads threshold and cooldown from environment when options are omitted", () => {
    withEnv(
      {
        OPENROUTER_CIRCUIT_FAILURE_THRESHOLD: "2",
        OPENROUTER_CIRCUIT_COOLDOWN_MS: "250",
      },
      () => {
        const breaker = new CircuitBreaker();
        assert.equal(breaker.failureThreshold, 2);
        assert.equal(breaker.cooldownMs, 250);
      }
    );

    withEnv(
      {
        OPENROUTER_CIRCUIT_FAILURE_THRESHOLD: "not-a-number",
        OPENROUTER_CIRCUIT_COOLDOWN_MS: "0",
      },
      () => {
        const breaker = new CircuitBreaker();
        assert.equal(breaker.failureThreshold, 5);
        assert.equal(breaker.cooldownMs, 60_000);
      }
    );
  });

  test("half-opens after cooldown and allows exactly one probe at a time", () => {
    let now = 1000;
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 500,
      now: () => now,
    });

    breaker.recordFailure({ status: 502 });
    breaker.recordFailure({ status: 502 });
    assert.equal(breaker.getState().state, CIRCUIT_STATES.OPEN);

    now += 499;
    assert.equal(breaker.getState().state, CIRCUIT_STATES.OPEN);
    assert.equal(breaker.isBlocking(), true);
    assert.equal(breaker.tryAcquire(), false);

    now += 1;
    // Read-only checks move the breaker to HALF_OPEN but do not take the probe.
    assert.equal(breaker.isBlocking(), false);
    assert.equal(breaker.getState().state, CIRCUIT_STATES.HALF_OPEN);
    assert.equal(breaker.getState().halfOpenProbeInFlight, false);

    assert.equal(breaker.tryAcquire(), true);
    assert.equal(breaker.getState().halfOpenProbeInFlight, true);
    assert.equal(breaker.isBlocking(), true);
    assert.equal(breaker.tryAcquire(), false);

    breaker.recordSuccess();
    assert.equal(breaker.getState().state, CIRCUIT_STATES.CLOSED);
    assert.equal(breaker.getState().consecutiveFailures, 0);
    assert.equal(breaker.getState().openedAt, null);
    assert.equal(breaker.getState().halfOpenProbeInFlight, false);
    assert.equal(breaker.isBlocking(), false);
  });

  test("re-opens for another cooldown when the half-open probe fails", () => {
    let now = 5000;
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 1000,
      now: () => now,
    });

    breaker.recordFailure({ status: 503 });
    assert.equal(breaker.getState().state, CIRCUIT_STATES.OPEN);

    now = 6000;
    assert.equal(breaker.tryAcquire(), true);
    assert.equal(breaker.getState().state, CIRCUIT_STATES.HALF_OPEN);

    now = 6200;
    breaker.recordFailure({ status: 429 });
    assert.equal(breaker.getState().state, CIRCUIT_STATES.OPEN);
    assert.equal(breaker.getState().openedAt, 6200);
    assert.equal(breaker.getState().halfOpenProbeInFlight, false);

    now = 7000;
    assert.equal(breaker.isBlocking(), true);
    now = 7200;
    assert.equal(breaker.isBlocking(), false);
    assert.equal(breaker.getState().state, CIRCUIT_STATES.HALF_OPEN);
  });

  test("closes the circuit when the half-open probe receives a non-transient error", () => {
    let now = 0;
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 100,
      now: () => now,
    });

    breaker.recordFailure({ status: 503 });
    now = 1000;
    assert.equal(breaker.tryAcquire(), true);
    assert.equal(breaker.getState().state, CIRCUIT_STATES.HALF_OPEN);

    breaker.recordFailure({ status: 402 });
    assert.equal(breaker.getState().state, CIRCUIT_STATES.CLOSED);
    assert.equal(breaker.getState().consecutiveFailures, 0);
    assert.equal(breaker.getState().halfOpenProbeInFlight, false);
  });

  test("classifies transient upstream errors", () => {
    assert.equal(isTransientUpstreamError({ status: 429 }), true);
    assert.equal(isTransientUpstreamError({ status: 500 }), true);
    assert.equal(isTransientUpstreamError({ status: 502 }), true);
    assert.equal(isTransientUpstreamError({ statusCode: 503 }), true);
    assert.equal(isTransientUpstreamError({ response: { status: 504 } }), true);
    assert.equal(isTransientUpstreamError({ code: "ECONNABORTED" }), true);
    assert.equal(isTransientUpstreamError({ code: "ETIMEDOUT" }), true);
    assert.equal(isTransientUpstreamError({ code: "TIMEOUT" }), true);
    assert.equal(
      isTransientUpstreamError({ name: "APIConnectionTimeoutError" }),
      true
    );

    assert.equal(isTransientUpstreamError({ status: 402 }), false);
    assert.equal(isTransientUpstreamError({ status: 400 }), false);
    assert.equal(isTransientUpstreamError({ status: 401 }), false);
    assert.equal(isTransientUpstreamError({ status: 404 }), false);
    assert.equal(isTransientUpstreamError({ status: 422 }), false);
    assert.equal(isTransientUpstreamError(new Error("bad request")), false);
    assert.equal(isTransientUpstreamError(null), false);
  });
});

describe("openRouterClient circuit breaker integration with aiService", () => {
  afterEach(() => {
    openRouterClient.chat.completions.create = originalCreate;
    sharedBreaker.failureThreshold = originalBreakerOptions.failureThreshold;
    sharedBreaker.cooldownMs = originalBreakerOptions.cooldownMs;
    sharedBreaker.reset();
  });

  test("opens after consecutive 429 responses and short-circuits later calls", async () => {
    sharedBreaker.failureThreshold = 2;
    sharedBreaker.cooldownMs = 60_000;

    let createCalls = 0;
    openRouterClient.chat.completions.create = async () => {
      createCalls += 1;
      throw Object.assign(new Error("rate limited"), { status: 429 });
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assert.rejects(
        () => aiService.evaluateSubmissionText("text", "Title", "Description"),
        (err) => err.code === "RATE_LIMIT" && err.statusCode === 429
      );
    }

    assert.equal(createCalls, 2);
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.OPEN);
    assert.equal(openRouterClient.isCircuitOpen(), true);

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      (err) => err.code === "CIRCUIT_OPEN" && err.statusCode === 503
    );
    assert.equal(createCalls, 2);
  });

  test("does not open on 402 insufficient-credit responses", async () => {
    sharedBreaker.failureThreshold = 1;
    sharedBreaker.cooldownMs = 60_000;

    let createCalls = 0;
    openRouterClient.chat.completions.create = async () => {
      createCalls += 1;
      throw Object.assign(new Error("payment required"), { status: 402 });
    };

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      (err) => err.code === "INSUFFICIENT_CREDITS" && err.statusCode === 402
    );
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.CLOSED);

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      (err) => err.code === "INSUFFICIENT_CREDITS"
    );
    assert.equal(createCalls, 2);
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.CLOSED);
  });

  test("counts timeout errors as transient upstream failures", async () => {
    sharedBreaker.failureThreshold = 1;
    sharedBreaker.cooldownMs = 60_000;

    let createCalls = 0;
    openRouterClient.chat.completions.create = async () => {
      createCalls += 1;
      throw Object.assign(new Error("request timed out"), { code: "ETIMEDOUT" });
    };

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      (err) => err.code === "TIMEOUT" && err.statusCode === 504
    );
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.OPEN);

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      (err) => err.code === "CIRCUIT_OPEN"
    );
    assert.equal(createCalls, 1);
  });

  test("recovers through a successful half-open probe after cooldown", async () => {
    sharedBreaker.failureThreshold = 1;
    sharedBreaker.cooldownMs = 60_000;

    openRouterClient.chat.completions.create = async () => {
      throw Object.assign(new Error("upstream unavailable"), { status: 503 });
    };

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      /upstream unavailable/
    );
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.OPEN);

    sharedBreaker.openedAt = Date.now() - sharedBreaker.cooldownMs - 1000;
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.HALF_OPEN);

    let probeCalls = 0;
    openRouterClient.chat.completions.create = async () => {
      probeCalls += 1;
      return validCompletion();
    };

    const result = await aiService.evaluateSubmissionText(
      "text",
      "Title",
      "Description"
    );

    assert.equal(probeCalls, 1);
    assert.equal(result.overallScore, 9);
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.CLOSED);
    assert.equal(sharedBreaker.getState().halfOpenProbeInFlight, false);
  });

  test("allows only one concurrent half-open probe through aiService", async () => {
    sharedBreaker.failureThreshold = 1;
    sharedBreaker.cooldownMs = 60_000;

    let createCalls = 0;
    openRouterClient.chat.completions.create = async () => {
      createCalls += 1;
      throw Object.assign(new Error("upstream unavailable"), { status: 503 });
    };

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      /upstream unavailable/
    );
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.OPEN);

    sharedBreaker.openedAt = Date.now() - sharedBreaker.cooldownMs - 1000;

    let resolveProbe;
    openRouterClient.chat.completions.create = () => {
      createCalls += 1;
      return new Promise((resolve) => {
        resolveProbe = resolve;
      });
    };

    const probePromise = aiService.evaluateSubmissionText(
      "text",
      "Title",
      "Description"
    );
    assert.equal(typeof resolveProbe, "function");
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.HALF_OPEN);
    assert.equal(sharedBreaker.getState().halfOpenProbeInFlight, true);

    await assert.rejects(
      () => aiService.evaluateSubmissionText("text", "Title", "Description"),
      (err) => err.code === "CIRCUIT_OPEN" && err.statusCode === 503
    );
    assert.equal(createCalls, 2);

    resolveProbe(validCompletion());
    const result = await probePromise;
    assert.equal(result.overallScore, 9);
    assert.equal(sharedBreaker.getState().state, CIRCUIT_STATES.CLOSED);
  });
});
