process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const Submission = require("../models/Submission");
const Track = require("../models/Track");
const aiService = require("../utils/aiService");
const { CircuitBreaker } = require("../utils/openRouterClient");
const {
  ScreeningQueue,
  computeIdempotencyKey,
} = require("../utils/screeningQueue");

const originals = {
  findOneAndUpdate: Submission.findOneAndUpdate,
  updateMany: Submission.updateMany,
  updateOne: Submission.updateOne,
  axiosGet: axios.get,
  trackFindById: Track.findById,
  evaluateSubmission: aiService.evaluateSubmission,
};

let records = [];

function matches(document, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$and") {
      return expected.every((clause) => matches(document, clause));
    }
    if (key === "$or") {
      return expected.some((clause) => matches(document, clause));
    }

    const actual = document[key];

    if (expected && typeof expected === "object" && !(expected instanceof Date)) {
      return Object.entries(expected).every(([operator, operand]) => {
        switch (operator) {
          case "$lte":
            return (
              actual != null &&
              new Date(actual).getTime() <= new Date(operand).getTime()
            );
          case "$lt":
            return actual != null && actual < operand;
          case "$gte":
            return actual != null && actual >= operand;
          case "$ne":
            return actual !== operand;
          case "$exists":
            return Object.prototype.hasOwnProperty.call(document, key) === operand;
          default:
            throw new Error(`Unsupported mock query operator: ${operator}`);
        }
      });
    }

    if (expected === null) return actual == null;
    return String(actual) === String(expected);
  });
}

function applyUpdate(document, update) {
  Object.assign(document, update.$set || {});
  for (const [key, increment] of Object.entries(update.$inc || {})) {
    document[key] = (document[key] || 0) + increment;
  }
  for (const key of Object.keys(update.$unset || {})) {
    delete document[key];
  }
}

describe("ScreeningQueue DLQ, idempotency, and circuit breaker", () => {
  before(() => {
    Submission.updateMany = async (filter, update) => {
      let matchedCount = 0;
      for (const doc of records) {
        if (matches(doc, filter)) {
          applyUpdate(doc, update);
          matchedCount += 1;
        }
      }
      return { matchedCount };
    };

    Submission.updateOne = async (filter, update) => {
      const target = records.find((doc) => matches(doc, filter));
      if (!target) return { matchedCount: 0 };
      applyUpdate(target, update);
      return { matchedCount: 1 };
    };

    Submission.findOneAndUpdate = async (filter, update, options = {}) => {
      const candidates = records.filter((doc) => matches(doc, filter));
      if (options.sort?.createdAt === 1) {
        candidates.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      }
      const target = candidates[0];
      if (!target) return null;
      applyUpdate(target, update);
      return target;
    };

    axios.get = async () => ({ data: Buffer.from("Valid project text") });
    Track.findById = async () => null;
  });

  after(() => {
    Submission.findOneAndUpdate = originals.findOneAndUpdate;
    Submission.updateMany = originals.updateMany;
    Submission.updateOne = originals.updateOne;
    axios.get = originals.axiosGet;
    Track.findById = originals.trackFindById;
    aiService.evaluateSubmission = originals.evaluateSubmission;
  });

  test("deduplicates duplicate enqueue requests with identical idempotency key", async () => {
    const key = computeIdempotencyKey("sub-1", "round-1", "v1");
    records = [
      {
        _id: "sub-1",
        status: "screened",
        screeningStatus: "completed",
        screeningIdempotencyKey: key,
        screeningDeadLettered: false,
      },
    ];

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({ success: true, text: "hello" }),
    });
    queue.processNext = async () => {};

    const first = await queue.enqueue("sub-1", {
      roundId: "round-1",
      rubricVersion: "v1",
    });
    assert.equal(first.enqueued, false);
    assert.equal(first.deduplicated, true);

    const forced = await queue.enqueue("sub-1", {
      roundId: "round-1",
      rubricVersion: "v1",
      force: true,
    });
    assert.equal(forced.enqueued, true);
    assert.equal(forced.deduplicated, false);
  });

  test("transitions terminal failures to DLQ and replays cleanly", async () => {
    records = [
      {
        _id: "sub-dlq",
        projectTitle: "DLQ test",
        fileUrl: "https://files.example.test/doc.txt",
        fileName: "doc.txt",
        status: "screening_pending",
        screeningStatus: "queued",
        screeningAttempts: 1,
        screeningIdempotencyKey: "idem-1",
        screeningDeadLettered: false,
        createdAt: new Date(),
      },
    ];

    aiService.evaluateSubmission = async () => {
      const err = new Error("OpenRouter 503 service unavailable");
      err.status = 503;
      throw err;
    };

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      maxAttempts: 2,
      retryBaseDelayMs: 1000,
      randomFn: () => 0.5,
      extractText: async () => ({ success: true, text: "Valid text content" }),
      circuitBreaker: new CircuitBreaker({ failureThreshold: 5, cooldownMs: 1000 }),
    });

    await queue.processNext();

    assert.equal(records[0].status, "submitted");
    assert.equal(records[0].screeningStatus, "failed");
    assert.equal(records[0].screeningDeadLettered, true);
    assert.ok(records[0].screeningDeadLetteredAt instanceof Date);
    assert.equal(records[0].screeningDlqMetadata.attempts, 2);

    queue.processNext = async () => {};
    const replayed = await queue.replayDeadLetter("sub-dlq");
    assert.ok(replayed);
    assert.equal(replayed.status, "screening_pending");
    assert.equal(replayed.screeningDeadLettered, false);
    assert.equal(replayed.screeningAttempts, 0);
  });

  test("opens circuit breaker on repeated 429/5xx and defers jobs without burning attempts", async () => {
    let now = 1000;
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 5000,
      nowFn: () => now,
    });

    const err429 = new Error("Rate limit 429");
    err429.status = 429;
    breaker.recordFailure(err429);
    assert.equal(breaker.getState().state, "closed");
    breaker.recordFailure(err429);
    assert.equal(breaker.getState().state, "open");
    assert.equal(breaker.canExecute(), false);

    records = [
      {
        _id: "sub-cb",
        projectTitle: "CB test",
        fileUrl: "https://files.example.test/doc.txt",
        fileName: "doc.txt",
        status: "screening_pending",
        screeningStatus: "queued",
        screeningAttempts: 0,
        createdAt: new Date(),
      },
    ];

    let aiCalled = false;
    aiService.evaluateSubmission = async () => {
      aiCalled = true;
      return {};
    };

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({ success: true, text: "Valid text content" }),
      circuitBreaker: breaker,
    });

    await queue.processNext();

    assert.equal(aiCalled, false);
    assert.equal(records[0].status, "screening_pending");
    assert.equal(records[0].screeningAttempts, 0);
    assert.match(records[0].screeningLastError, /circuit breaker is open/i);

    now += 6000;
    assert.equal(breaker.canExecute(), true);
    assert.equal(breaker.getState().state, "half_open");
    breaker.recordSuccess();
    assert.equal(breaker.getState().state, "closed");
  });
});
