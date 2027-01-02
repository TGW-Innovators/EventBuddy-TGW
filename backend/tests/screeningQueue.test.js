process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const Submission = require("../models/Submission");
const Track = require("../models/Track");
const aiService = require("../utils/aiService");
const { ScreeningQueue } = require("../utils/screeningQueue");

const originals = {
  findOneAndUpdate: Submission.findOneAndUpdate,
  updateMany: Submission.updateMany,
  updateOne: Submission.updateOne,
  axiosGet: axios.get,
  trackFindById: Track.findById,
  evaluateSubmission: aiService.evaluateSubmission,
};

let records = [];
let aiCalls = 0;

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
            return actual != null && new Date(actual).getTime() <= new Date(operand).getTime();
          case "$lt":
            return actual != null && actual < operand;
          case "$gte":
            return actual != null && actual >= operand;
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

function createSubmission(overrides = {}) {
  return {
    _id: "submission-1",
    projectTitle: "Queue recovery test",
    projectDescription: "A sample submission used by the screening queue tests.",
    fileUrl: "https://files.example.test/submission.txt",
    fileName: "submission.txt",
    track: null,
    status: "screening_pending",
    shortlistStatus: "pending",
    screeningStatus: "queued",
    screeningAttempts: 0,
    screeningClaimedAt: null,
    screeningLeaseToken: null,
    screeningRetryAt: null,
    screeningLastError: null,
    screeningFailedAt: null,
    createdAt: new Date(Date.now() - 1000),
    ...overrides,
  };
}

describe("ScreeningQueue lease recovery", () => {
  before(() => {
    Submission.findOneAndUpdate = async (filter, update, options = {}) => {
      let candidates = records.filter((record) => matches(record, filter));

      if (options.sort) {
        const [[field, direction]] = Object.entries(options.sort);
        candidates = candidates.sort(
          (left, right) =>
            (new Date(left[field]).getTime() - new Date(right[field]).getTime()) *
            direction
        );
      }

      const document = candidates[0];
      if (!document) return null;

      applyUpdate(document, update);
      return document;
    };

    Submission.updateMany = async (filter, update) => {
      const matched = records.filter((record) => matches(record, filter));
      matched.forEach((record) => applyUpdate(record, update));
      return { acknowledged: true, matchedCount: matched.length, modifiedCount: matched.length };
    };

    Submission.updateOne = async (filter, update) => {
      const document = records.find((record) => matches(record, filter));
      if (!document) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      applyUpdate(document, update);
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    };

    axios.get = async () => ({ data: Buffer.from("sample deliverable text") });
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

  test("recovers an expired worker claim and leaves a live lease untouched", async () => {
    const now = Date.now();
    records = [
      createSubmission({
        _id: "stale-job",
        status: "screening",
        screeningStatus: "processing",
        screeningAttempts: 1,
        screeningClaimedAt: new Date(now - 5000),
        screeningLeaseToken: "interrupted-worker-token",
        createdAt: new Date(now - 2000),
      }),
      createSubmission({
        _id: "active-job",
        status: "screening",
        screeningStatus: "processing",
        screeningAttempts: 1,
        screeningClaimedAt: new Date(now),
        screeningLeaseToken: "live-worker-token",
      }),
    ];
    aiCalls = 0;
    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      return {
        score: 91,
        feedback: "Screened after recovery",
        domains: { technical: 90, design: 92, viability: 91 },
        aiAnalysis: { summary: "Recovered successfully" },
      };
    };

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Sample extracted project document content.",
        error: null,
      }),
      leaseDurationMs: 1000,
      heartbeatIntervalMs: 250,
      maxAttempts: 3,
    });

    await queue.processNext();

    const staleJob = records.find((record) => record._id === "stale-job");
    const activeJob = records.find((record) => record._id === "active-job");

    assert.equal(staleJob.status, "screened");
    assert.equal(staleJob.screeningStatus, "completed");
    assert.equal(staleJob.screeningAttempts, 2);
    assert.equal(staleJob.aiScore, 91);
    assert.equal(staleJob.screeningLeaseToken, undefined);
    assert.equal(activeJob.status, "screening");
    assert.equal(activeJob.screeningLeaseToken, "live-worker-token");
    assert.equal(aiCalls, 1);
  });

  test("recovers screening records created before lease metadata existed", async () => {
    const legacyJob = createSubmission({
      status: "screening",
      screeningStatus: "processing",
    });
    delete legacyJob.screeningClaimedAt;
    delete legacyJob.screeningLeaseToken;
    delete legacyJob.screeningAttempts;
    delete legacyJob.screeningRetryAt;
    records = [legacyJob];
    aiCalls = 0;
    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      return {
        score: 84,
        feedback: "Legacy job recovered",
        domains: { technical: 84, design: 84, viability: 84 },
        aiAnalysis: { summary: "Recovered legacy job" },
      };
    };

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Sample extracted project document content.",
        error: null,
      }),
      leaseDurationMs: 1000,
      heartbeatIntervalMs: 250,
      maxAttempts: 3,
    });

    await queue.processNext();

    assert.equal(legacyJob.status, "screened");
    assert.equal(legacyJob.screeningStatus, "completed");
    assert.equal(legacyJob.screeningAttempts, 1);
    assert.equal(aiCalls, 1);
  });

  test("does not reclaim a live job while its heartbeat refreshes the lease", async () => {
    records = [
      createSubmission({
        status: "screening_pending",
        screeningStatus: "queued",
      }),
    ];
    aiCalls = 0;

    let releaseEvaluation;
    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      await new Promise((resolve) => {
        releaseEvaluation = resolve;
      });
      return {
        score: 88,
        feedback: "Complete",
        domains: { technical: 88, design: 88, viability: 88 },
        aiAnalysis: { summary: "Complete" },
      };
    };

    const firstWorker = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Sample extracted project document content.",
        error: null,
      }),
      leaseDurationMs: 150,
      heartbeatIntervalMs: 30,
      maxAttempts: 3,
    });
    const secondWorker = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Sample extracted project document content.",
        error: null,
      }),
      leaseDurationMs: 150,
      heartbeatIntervalMs: 30,
      maxAttempts: 3,
    });

    const firstRun = firstWorker.processNext();
    for (let attempt = 0; attempt < 20 && !releaseEvaluation; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(typeof releaseEvaluation, "function");

    await new Promise((resolve) => setTimeout(resolve, 220));
    await secondWorker.processNext();

    assert.equal(aiCalls, 1);
    assert.equal(records[0].screeningStatus, "processing");

    releaseEvaluation();
    await firstRun;
    assert.equal(records[0].status, "screened");
    assert.equal(records[0].screeningStatus, "completed");
  });

  test("backs off after a transient failure and retries within the configured limit", async () => {
    records = [createSubmission()];
    aiCalls = 0;
    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error("OpenRouter temporarily unavailable");
    };

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Sample extracted project document content.",
        error: null,
      }),
      leaseDurationMs: 1000,
      heartbeatIntervalMs: 250,
      retryBaseDelayMs: 60_000,
      maxAttempts: 3,
    });

    await queue.processNext();

    assert.equal(aiCalls, 1);
    assert.equal(records[0].status, "screening_pending");
    assert.equal(records[0].screeningStatus, "queued");
    assert.equal(records[0].screeningAttempts, 1);
    assert.ok(records[0].screeningRetryAt instanceof Date);
    assert.ok(records[0].screeningRetryAt.getTime() > Date.now());
    assert.equal(records[0].screeningFailedAt, null);
    assert.match(records[0].screeningLastError, /temporarily unavailable/);
  });

  test("marks an expired job as terminally failed after the maximum attempts", async () => {
    records = [
      createSubmission({
        status: "screening",
        screeningStatus: "processing",
        screeningAttempts: 3,
        screeningClaimedAt: new Date(Date.now() - 10_000),
        screeningLeaseToken: "last-interrupted-worker",
      }),
    ];
    aiCalls = 0;

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Sample extracted project document content.",
        error: null,
      }),
      leaseDurationMs: 1000,
      heartbeatIntervalMs: 250,
      maxAttempts: 3,
    });

    await queue.processNext();

    assert.equal(aiCalls, 0);
    assert.equal(records[0].status, "submitted");
    assert.equal(records[0].screeningStatus, "failed");
    assert.equal(records[0].screeningAttempts, 3);
    assert.ok(records[0].screeningFailedAt instanceof Date);
    assert.match(records[0].screeningLastError, /expired after 3 attempts/);
    assert.equal(records[0].screeningLeaseToken, undefined);
  });

  test("does not call AI when PDF extraction fails", async () => {
    const extractionError = "PDF text extraction failed: corrupted document";
    records = [createSubmission({ fileName: "submission.pdf" })];
    aiCalls = 0;

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: false,
        text: "",
        error: extractionError,
      }),
      maxAttempts: 3,
      retryBaseDelayMs: 60000,
    });

    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error("AI must not be called");
    };

    await queue.processNext();

    assert.equal(aiCalls, 0);
    assert.equal(records[0].screeningStatus, "queued");
    assert.equal(records[0].status, "screening_pending");
    assert.match(records[0].screeningLastError, /PDF text extraction failed/);
    assert.ok(records[0].screeningRetryAt instanceof Date);
  });

  test("does not call AI when PPTX extraction fails", async () => {
    records = [createSubmission({ fileName: "submission.pptx" })];
    aiCalls = 0;

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: false,
        text: "",
        error: "PPTX text extraction failed: invalid presentation",
      }),
      maxAttempts: 3,
    });

    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error("AI must not be called");
    };

    await queue.processNext();

    assert.equal(aiCalls, 0);
    assert.equal(records[0].screeningStatus, "queued");
    assert.match(records[0].screeningLastError, /PPTX text extraction failed/);
  });

  test("does not call AI when extraction returns empty text", async () => {
    records = [createSubmission({ fileName: "submission.pdf" })];
    aiCalls = 0;

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "   \n\t ",
        error: null,
      }),
      maxAttempts: 3,
    });

    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error("AI must not be called");
    };

    await queue.processNext();

    assert.equal(aiCalls, 0);
    assert.equal(records[0].screeningStatus, "queued");
    assert.match(records[0].screeningLastError, /meaningful extractable text/);
  });

  test("does not call AI when extraction reports an unsupported format", async () => {
    records = [createSubmission({ fileName: "submission.docx" })];
    aiCalls = 0;

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: false,
        text: "",
        error: "Unsupported file format for text extraction: .docx",
      }),
      maxAttempts: 3,
    });

    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error("AI must not be called");
    };

    await queue.processNext();

    assert.equal(aiCalls, 0);
    assert.equal(records[0].screeningStatus, "queued");
    assert.match(records[0].screeningLastError, /Unsupported file format/);
  });

  test("successfully evaluates a document with valid extracted text", async () => {
    records = [createSubmission({ fileName: "submission.pdf" })];
    aiCalls = 0;

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "A valid project proposal with meaningful content.",
        error: null,
      }),
      maxAttempts: 3,
    });

    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      return {
        score: 90,
        feedback: "Successfully evaluated",
        domains: { technical: 90, design: 90, viability: 90 },
        aiAnalysis: { summary: "Valid document" },
      };
    };

    await queue.processNext();

    assert.equal(aiCalls, 1);
    assert.equal(records[0].screeningStatus, "completed");
    assert.equal(records[0].status, "screened");
    assert.equal(
      records[0].extractedText,
      "A valid project proposal with meaningful content."
    );
    });

  test("does not complete screening when AI evaluation response is invalid", async () => {
    records = [createSubmission({ fileName: "submission.pdf" })];
    aiCalls = 0;

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "A valid project proposal with meaningful content.",
        error: null,
      }),
      leaseDurationMs: 1000,
      heartbeatIntervalMs: 250,
      retryBaseDelayMs: 60000,
      maxAttempts: 3,
    });

    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error(
        "Invalid AI evaluation response: overallScore must be between 1 and 10"
      );
    };

    await queue.processNext();

    assert.equal(aiCalls, 1);
    assert.equal(records[0].status, "screening_pending");
    assert.equal(records[0].screeningStatus, "queued");
    assert.notEqual(records[0].status, "screened");
    assert.notEqual(records[0].screeningStatus, "completed");
    assert.equal(records[0].aiScore, undefined);
    assert.match(records[0].screeningLastError, /Invalid AI evaluation response/);
    assert.ok(records[0].screeningRetryAt instanceof Date);
  });

});

describe("ScreeningQueue configuration parsing", () => {
  const ENV_KEYS = [
    "AI_SCREENING_LEASE_MS",
    "AI_SCREENING_SCAN_INTERVAL_MS",
    "AI_SCREENING_MAX_ATTEMPTS",
    "AI_SCREENING_RETRY_BASE_DELAY_MS",
  ];
  const DEFAULTS = {
    leaseDurationMs: 600_000,
    scanIntervalMs: 30_000,
    maxAttempts: 3,
    retryBaseDelayMs: 30_000,
  };

  // Construct a queue with exactly the given AI_SCREENING_* environment
  // (all four variables are cleared first, then restored afterwards) and
  // capture any fallback warnings instead of printing them.
  function constructWithEnv(overrides = {}, options = {}) {
    const savedEnv = Object.fromEntries(
      ENV_KEYS.map((key) => [key, process.env[key]])
    );
    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args.join(" "));

    try {
      for (const key of ENV_KEYS) delete process.env[key];
      Object.assign(process.env, overrides);
      const queue = new ScreeningQueue({
        autoStart: false,
        autoDrain: false,
        ...options,
      });
      return { queue, warnings };
    } finally {
      console.warn = originalWarn;
      for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
  }

  function assertDefaults(queue) {
    for (const [property, expected] of Object.entries(DEFAULTS)) {
      assert.equal(queue[property], expected, property);
    }
  }

  test("accepts complete positive integer strings for every worker setting", () => {
    const { queue, warnings } = constructWithEnv({
      AI_SCREENING_LEASE_MS: "120000",
      AI_SCREENING_SCAN_INTERVAL_MS: "45000",
      AI_SCREENING_MAX_ATTEMPTS: "5",
      AI_SCREENING_RETRY_BASE_DELAY_MS: "15000",
    });

    assert.equal(queue.leaseDurationMs, 120_000);
    assert.equal(queue.scanIntervalMs, 45_000);
    assert.equal(queue.maxAttempts, 5);
    assert.equal(queue.retryBaseDelayMs, 15_000);
    assert.equal(queue.heartbeatIntervalMs, 40_000);
    assert.deepEqual(warnings, []);
  });

  test("uses the documented defaults when the settings are missing or empty", () => {
    for (const overrides of [
      {},
      Object.fromEntries(ENV_KEYS.map((key) => [key, ""])),
      Object.fromEntries(ENV_KEYS.map((key) => [key, "   "])),
    ]) {
      const { queue, warnings } = constructWithEnv(overrides);
      assertDefaults(queue);
      assert.deepEqual(warnings, []);
    }
  });

  // Each malformed value is applied to all four settings at once so the
  // table also proves lease, scan interval, max attempts, and retry delay
  // share exactly the same validation and fallback handling.
  const malformedValues = [
    "30000ms", // trailing text (previously parsed as 30000)
    "1.5", // decimal (previously parsed as 1)
    "3.0",
    "1e3", // exponent notation
    "0x10", // hex notation
    "+30000", // explicit sign
    "-5", // negative
    "0", // zero
    "00",
    "3_000",
    "3,000",
    "abc",
    "NaN",
    "Infinity",
    "9007199254740992", // Number.MAX_SAFE_INTEGER + 1
    "9007199254740993", // rounds to an unsafe integer
    "999999999999999999999999",
  ];

  for (const value of malformedValues) {
    test(`falls back to defaults for malformed value ${JSON.stringify(value)}`, () => {
      const { queue, warnings } = constructWithEnv(
        Object.fromEntries(ENV_KEYS.map((key) => [key, value]))
      );

      assertDefaults(queue);
      assert.equal(warnings.length, ENV_KEYS.length);
      for (const key of ENV_KEYS) {
        assert.ok(
          warnings.some((warning) => warning.includes(key)),
          `expected a fallback warning naming ${key}`
        );
      }
    });
  }

  test("accepts boundary values, surrounding whitespace, and leading zeros", () => {
    const maxSafe = String(Number.MAX_SAFE_INTEGER);
    const { queue, warnings } = constructWithEnv({
      AI_SCREENING_LEASE_MS: maxSafe,
      AI_SCREENING_SCAN_INTERVAL_MS: " 45000 ",
      AI_SCREENING_MAX_ATTEMPTS: "0003",
      AI_SCREENING_RETRY_BASE_DELAY_MS: "1",
    });

    assert.equal(queue.leaseDurationMs, Number.MAX_SAFE_INTEGER);
    assert.equal(queue.scanIntervalMs, 45_000);
    assert.equal(queue.maxAttempts, 3);
    assert.equal(queue.retryBaseDelayMs, 1);
    assert.deepEqual(warnings, []);
  });

  test("accepts positive safe integer options passed programmatically", () => {
    const { queue, warnings } = constructWithEnv(
      {},
      {
        leaseDurationMs: 90_000,
        scanIntervalMs: 10_000,
        maxAttempts: 4,
        retryBaseDelayMs: 5_000,
        heartbeatIntervalMs: 2_500,
      }
    );

    assert.equal(queue.leaseDurationMs, 90_000);
    assert.equal(queue.scanIntervalMs, 10_000);
    assert.equal(queue.maxAttempts, 4);
    assert.equal(queue.retryBaseDelayMs, 5_000);
    assert.equal(queue.heartbeatIntervalMs, 2_500);
    assert.deepEqual(warnings, []);
  });

  const malformedOptions = [1.5, 0, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1];
  for (const value of malformedOptions) {
    test(`falls back to defaults for malformed numeric option ${String(value)}`, () => {
      const { queue, warnings } = constructWithEnv(
        {},
        {
          leaseDurationMs: value,
          scanIntervalMs: value,
          maxAttempts: value,
          retryBaseDelayMs: value,
        }
      );

      assertDefaults(queue);
      assert.equal(warnings.length, ENV_KEYS.length);
    });
  }
});
