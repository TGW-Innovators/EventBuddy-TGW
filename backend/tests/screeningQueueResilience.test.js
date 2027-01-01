process.env.NODE_ENV = "test";

const { test, describe, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const Submission = require("../models/Submission");
const Event = require("../models/Event");
const Round = require("../models/Round");
const Track = require("../models/Track");
const aiService = require("../utils/aiService");
const openRouterClient = require("../utils/openRouterClient");
const {
  RUBRIC_SOURCES,
  computeRubricVersion: computeEffectiveRubricVersion,
} = require("../utils/rubricResolver");
const {
  ScreeningQueue,
  buildScreeningIdempotencyKey,
  computeRubricVersion,
} = require("../utils/screeningQueue");

const { CIRCUIT_STATES } = openRouterClient;

const originals = {
  findOneAndUpdate: Submission.findOneAndUpdate,
  updateMany: Submission.updateMany,
  updateOne: Submission.updateOne,
  findById: Submission.findById,
  eventFindById: Event.findById,
  roundFindOne: Round.findOne,
  trackFindById: Track.findById,
  axiosGet: axios.get,
  evaluateSubmission: aiService.evaluateSubmission,
  createCompletion: openRouterClient.chat.completions.create,
};

const rubricA = [
  { name: "Impact", weight: 50, description: "Real-world impact" },
  { name: "Technical", weight: 50, description: "Technical depth" },
];
const rubricB = [
  { name: "Impact", weight: 40, description: "Real-world impact" },
  { name: "Technical", weight: 60, description: "Technical depth" },
];

const validEvaluation = {
  technicalScore: 9,
  designScore: 9,
  viabilityScore: 9,
  noveltyScore: 9,
  overallScore: 9,
  domain: "Web App",
  trackMatch: "Strong fit",
  summary: "End-to-end queue evaluation.",
  strengths: ["Reliable queue"],
  weaknesses: ["None"],
  shortlistRecommendation: true,
  shortlistReason: "High score.",
};

let records = [];
let events = new Map();
let rounds = new Map();
let findByIdCalls = 0;
let lastUpdateManyOptions = null;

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
          case "$exists":
            return (
              Object.prototype.hasOwnProperty.call(document, key) === operand
            );
          case "$ne":
            if (actual == null) return operand != null;
            return String(actual) !== String(operand);
          case "$nin":
            if (actual == null) return true;
            return !operand.some((value) => String(actual) === String(value));
          case "$in":
            if (actual == null) return false;
            return operand.some((value) => String(actual) === String(value));
          default:
            throw new Error(`Unsupported mock query operator: ${operator}`);
        }
      });
    }

    if (expected === null) return actual == null;
    return String(actual) === String(expected);
  });
}

function resolvePipelineValue(value, document) {
  if (
    typeof value === "string" &&
    value.startsWith("$") &&
    !value.startsWith("$$")
  ) {
    return document[value.slice(1)];
  }

  if (
    value &&
    typeof value === "object" &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  ) {
    const resolved = {};
    for (const [key, nested] of Object.entries(value)) {
      const nestedValue = resolvePipelineValue(nested, document);
      if (nestedValue !== undefined) resolved[key] = nestedValue;
    }
    return resolved;
  }

  return value;
}

function applyPipelineUpdate(document, pipeline) {
  for (const stage of pipeline) {
    if (stage.$set) {
      for (const [key, value] of Object.entries(stage.$set)) {
        const resolved = resolvePipelineValue(value, document);
        if (resolved === "$$REMOVE" || resolved === undefined) {
          delete document[key];
        } else {
          document[key] = resolved;
        }
      }
    }

    if (stage.$unset) {
      const keys = Array.isArray(stage.$unset)
        ? stage.$unset
        : Object.keys(stage.$unset);
      for (const key of keys) delete document[key];
    }
  }
}

function applyUpdate(document, update) {
  if (Array.isArray(update)) {
    applyPipelineUpdate(document, update);
    return;
  }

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
    projectTitle: "Queue resilience test",
    projectDescription: "A sample submission used by queue resilience tests.",
    fileUrl: "https://files.example.test/submission.txt",
    fileName: "submission.txt",
    round: null,
    event: "event-1",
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
    screeningIdempotencyKey: null,
    screeningRubricVersion: null,
    screeningDeadLetter: false,
    screeningDeadLetterAt: null,
    screeningDeadLetterReason: null,
    screeningDeadLetterMeta: null,
    createdAt: new Date(Date.now() - 1000),
    ...overrides,
  };
}

function createQueue(overrides = {}) {
  return new ScreeningQueue({
    autoStart: false,
    autoDrain: false,
    extractText: async () => ({
      success: true,
      text: "Extracted proposal text with meaningful content.",
      error: null,
    }),
    leaseDurationMs: 1000,
    heartbeatIntervalMs: 250,
    maxAttempts: 3,
    ...overrides,
  });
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

describe("ScreeningQueue idempotency and resilience", () => {
  beforeEach(() => {
    records = [];
    events = new Map();
    rounds = new Map();
    findByIdCalls = 0;
    lastUpdateManyOptions = null;

    Submission.findOneAndUpdate = async (filter, update, options = {}) => {
      let candidates = records.filter((record) => matches(record, filter));

      if (options.sort) {
        const [[field, direction]] = Object.entries(options.sort);
        candidates = candidates.sort(
          (left, right) =>
            (new Date(left[field]).getTime() -
              new Date(right[field]).getTime()) *
            direction
        );
      }

      const document = candidates[0];
      if (!document) return null;

      applyUpdate(document, update);
      return document;
    };

    Submission.updateMany = async (filter, update, options = {}) => {
      lastUpdateManyOptions = options;
      if (Array.isArray(update) && !options.updatePipeline) {
        throw new Error(
          "Cannot pass an array to query updates unless the `updatePipeline` option is set."
        );
      }
      const matched = records.filter((record) => matches(record, filter));
      matched.forEach((record) => applyUpdate(record, update));
      return {
        acknowledged: true,
        matchedCount: matched.length,
        modifiedCount: matched.length,
      };
    };

    Submission.updateOne = async (filter, update) => {
      const document = records.find((record) => matches(record, filter));
      if (!document) {
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      }
      applyUpdate(document, update);
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    };

    Submission.findById = (id) => {
      findByIdCalls += 1;
      return {
        select: async () =>
          records.find((record) => String(record._id) === String(id)) || null,
      };
    };

    Event.findById = (id) => {
      const doc = events.get(String(id)) || null;
      return {
        select: () => ({
          lean: async () => doc,
          then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
        }),
        lean: async () => doc,
      };
    };

    Round.findOne = (filter) => {
      const roundId = filter?._id?.$eq ?? filter?._id;
      const eventId = filter?.event?.$eq ?? filter?.event;
      const candidate = rounds.get(String(roundId)) || null;
      const doc =
        candidate && (!eventId || String(candidate.event) === String(eventId))
          ? candidate
          : null;
      return {
        select: () => ({
          lean: async () => doc,
          then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
        }),
        lean: async () => doc,
      };
    };

    Track.findById = async () => null;
    axios.get = async () => ({ data: Buffer.from("sample deliverable text") });
    aiService.evaluateSubmission = originals.evaluateSubmission;
    openRouterClient.chat.completions.create = originals.createCompletion;
  });

  after(() => {
    Submission.findOneAndUpdate = originals.findOneAndUpdate;
    Submission.updateMany = originals.updateMany;
    Submission.updateOne = originals.updateOne;
    Submission.findById = originals.findById;
    Event.findById = originals.eventFindById;
    Round.findOne = originals.roundFindOne;
    Track.findById = originals.trackFindById;
    axios.get = originals.axiosGet;
    aiService.evaluateSubmission = originals.evaluateSubmission;
    openRouterClient.chat.completions.create = originals.createCompletion;
    openRouterClient.circuitBreaker.reset();
  });

  test("builds idempotency keys and resolves round and rubric from storage when omitted", async () => {
    assert.equal(computeRubricVersion([]), "v1");
    assert.equal(computeRubricVersion(null), "v1");
    const versionA = computeRubricVersion(rubricA);
    assert.match(versionA, /^[0-9a-f]{12}$/);
    assert.equal(computeRubricVersion([...rubricA]), versionA);
    assert.notEqual(versionA, computeRubricVersion(rubricB));
    assert.equal(
      buildScreeningIdempotencyKey("sub-1", "round-1", versionA),
      `sub-1:round-1:${versionA}`
    );
    assert.equal(
      buildScreeningIdempotencyKey("sub-1", null, null),
      "sub-1:event:v1"
    );

    const effectiveVersionA = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.EVENT,
      roundId: null,
      criteria: rubricA,
    });
    const effectiveDefaultVersion = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.DEFAULT,
      roundId: null,
      criteria: [],
    });

    events.set("event-1", { _id: "event-1", evaluationCriteria: rubricA });
    records = [
      createSubmission({
        _id: "sub-resolve",
        round: "round-7",
        event: "event-1",
      }),
    ];
    const queue = createQueue();
    let processNextCalls = 0;
    queue.processNext = async () => {
      processNextCalls += 1;
    };

    findByIdCalls = 0;
    const resolved = await queue.enqueue("sub-resolve");
    assert.equal(resolved.enqueued, true);
    assert.equal(
      resolved.idempotencyKey,
      `sub-resolve:round-7:${effectiveVersionA}`
    );
    assert.equal(resolved.rubricVersion, effectiveVersionA);
    assert.equal(findByIdCalls, 1);
    assert.equal(records[0].screeningIdempotencyKey, resolved.idempotencyKey);
    assert.equal(records[0].screeningRubricVersion, effectiveVersionA);
    assert.equal(processNextCalls, 1);

    records = [
      createSubmission({
        _id: "sub-explicit",
        round: "round-7",
        event: "event-1",
      }),
    ];
    const explicitQueue = createQueue();
    explicitQueue.processNext = async () => {};
    findByIdCalls = 0;
    const explicit = await explicitQueue.enqueue("sub-explicit", {
      roundId: "round-7",
      evaluationCriteria: rubricA,
    });
    assert.equal(explicit.enqueued, true);
    assert.equal(
      explicit.idempotencyKey,
      `sub-explicit:round-7:${effectiveVersionA}`
    );
    assert.equal(findByIdCalls, 1);

    records = [
      createSubmission({
        _id: "sub-custom-version",
        round: "round-3",
        event: "event-1",
      }),
    ];
    const customQueue = createQueue();
    customQueue.processNext = async () => {};
    const custom = await customQueue.enqueue("sub-custom-version", {
      roundId: "round-3",
      rubricVersion: "rubric-v9",
    });
    assert.equal(custom.enqueued, true);
    assert.equal(
      custom.idempotencyKey,
      "sub-custom-version:round-3:rubric-v9"
    );
    assert.equal(custom.rubricVersion, "rubric-v9");

    records = [
      createSubmission({
        _id: "sub-legacy",
        round: null,
        event: "event-empty",
      }),
    ];
    events.set("event-empty", { _id: "event-empty", evaluationCriteria: [] });
    const legacyQueue = createQueue();
    legacyQueue.processNext = async () => {};
    const legacy = await legacyQueue.enqueue("sub-legacy");
    assert.equal(legacy.enqueued, true);
    assert.equal(
      legacy.idempotencyKey,
      `sub-legacy:event:${effectiveDefaultVersion}`
    );
    assert.equal(legacy.rubricVersion, effectiveDefaultVersion);
  });

  test("fails enqueue when submission, event, or round lookup errors instead of falling back", async () => {
    events.set("event-1", { _id: "event-1", evaluationCriteria: rubricA });
    records = [
      createSubmission({
        _id: "sub-db-err",
        round: "round-1",
        event: "event-1",
      }),
    ];
    const queue = createQueue();
    let processNextCalls = 0;
    queue.processNext = async () => {
      processNextCalls += 1;
    };

    // 1. Missing submission returns not_found without persisting a fallback key
    const missing = await queue.enqueue("does-not-exist");
    assert.equal(missing.enqueued, false);
    assert.equal(missing.deduplicated, false);
    assert.equal(missing.reason, "not_found");
    assert.equal(missing.idempotencyKey, undefined);
    assert.equal(processNextCalls, 0);

    // 2. Submission.findById DB error fails enqueue
    const savedFindById = Submission.findById;
    Submission.findById = () => ({
      select: async () => {
        throw new Error("submission lookup failed");
      },
    });
    try {
      const subErr = await queue.enqueue("sub-db-err");
      assert.equal(subErr.enqueued, false);
      assert.equal(subErr.deduplicated, false);
      assert.match(subErr.error, /submission lookup failed/);
      assert.equal(subErr.idempotencyKey, undefined);
      assert.equal(records[0].screeningIdempotencyKey, null);
      assert.equal(processNextCalls, 0);
    } finally {
      Submission.findById = savedFindById;
    }

    // 3. Round.findOne DB error fails enqueue instead of falling back to event rubric
    const savedRoundFindOne = Round.findOne;
    Round.findOne = () => ({
      select: () => ({
        lean: async () => {
          throw new Error("round lookup failed");
        },
      }),
    });
    try {
      const roundErr = await queue.enqueue("sub-db-err");
      assert.equal(roundErr.enqueued, false);
      assert.equal(roundErr.deduplicated, false);
      assert.match(roundErr.error, /round lookup failed/);
      assert.equal(roundErr.idempotencyKey, undefined);
      assert.equal(records[0].screeningIdempotencyKey, null);
      assert.equal(processNextCalls, 0);
    } finally {
      Round.findOne = savedRoundFindOne;
    }

    // 4. Event.findById DB error fails enqueue instead of falling back to default rubric
    const savedEventFindById = Event.findById;
    Event.findById = () => ({
      select: () => ({
        lean: async () => {
          throw new Error("event lookup failed");
        },
      }),
    });
    try {
      const eventErr = await queue.enqueue("sub-db-err");
      assert.equal(eventErr.enqueued, false);
      assert.equal(eventErr.deduplicated, false);
      assert.match(eventErr.error, /event lookup failed/);
      assert.equal(eventErr.idempotencyKey, undefined);
      assert.equal(records[0].screeningIdempotencyKey, null);
      assert.equal(processNextCalls, 0);
    } finally {
      Event.findById = savedEventFindById;
    }
  });

  test("uses effective round-specific rubric and allows re-screen when round rubric changes", async () => {
    events.set("event-1", { _id: "event-1", evaluationCriteria: rubricA });
    rounds.set("round-1", { _id: "round-1", event: "event-1", rubrics: rubricA });
    const roundVersionA = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.ROUND,
      roundId: "round-1",
      criteria: rubricA,
    });
    const roundVersionB = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.ROUND,
      roundId: "round-1",
      criteria: rubricB,
    });

    records = [
      createSubmission({
        _id: "sub-round-rubric",
        round: "round-1",
        event: "event-1",
      }),
    ];

    const queue = createQueue();
    let processNextCalls = 0;
    queue.processNext = async () => {
      processNextCalls += 1;
    };

    const first = await queue.enqueue("sub-round-rubric");
    assert.equal(first.enqueued, true);
    assert.equal(first.rubricVersion, roundVersionA);
    assert.equal(
      first.idempotencyKey,
      `sub-round-rubric:round-1:${roundVersionA}`
    );
    assert.equal(processNextCalls, 1);

    // Same round rubric while completed deduplicates
    records[0].status = "screened";
    records[0].screeningStatus = "completed";
    const dup = await queue.enqueue("sub-round-rubric");
    assert.equal(dup.enqueued, false);
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.rubricVersion, roundVersionA);
    assert.equal(processNextCalls, 1);

    // Changing only the round's rubric (event criteria unchanged) produces a
    // new idempotency key and allows a legitimate re-screen without force.
    rounds.set("round-1", { _id: "round-1", event: "event-1", rubrics: rubricB });
    const afterChange = await queue.enqueue("sub-round-rubric");
    assert.equal(afterChange.enqueued, true);
    assert.equal(afterChange.deduplicated, false);
    assert.equal(afterChange.rubricVersion, roundVersionB);
    assert.equal(
      afterChange.idempotencyKey,
      `sub-round-rubric:round-1:${roundVersionB}`
    );
    assert.equal(processNextCalls, 2);
  });

  test("deduplicates duplicate enqueues while queued, processing, or completed", async () => {
    events.set("event-1", { _id: "event-1", evaluationCriteria: rubricA });
    const effectiveVersionA = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.EVENT,
      roundId: null,
      criteria: rubricA,
    });
    records = [
      createSubmission({
        _id: "sub-dup",
        round: "round-1",
        event: "event-1",
      }),
    ];

    const queue = createQueue();
    let processNextCalls = 0;
    queue.processNext = async () => {
      processNextCalls += 1;
    };
    const options = { roundId: "round-1", evaluationCriteria: rubricA };

    const first = await queue.enqueue("sub-dup", options);
    assert.equal(first.enqueued, true);
    assert.equal(first.deduplicated, false);
    assert.equal(processNextCalls, 1);
    const key = first.idempotencyKey;
    assert.equal(key, `sub-dup:round-1:${effectiveVersionA}`);

    const record = records[0];
    record.screeningAttempts = 1;

    const whileQueued = await queue.enqueue("sub-dup", options);
    assert.equal(whileQueued.enqueued, false);
    assert.equal(whileQueued.deduplicated, true);
    assert.equal(whileQueued.idempotencyKey, key);
    assert.equal(processNextCalls, 1);
    assert.equal(record.screeningAttempts, 1);
    assert.equal(record.status, "screening_pending");
    assert.equal(record.screeningStatus, "queued");

    record.status = "screening";
    record.screeningStatus = "processing";
    record.screeningAttempts = 1;
    record.screeningLeaseToken = "worker-lease";

    const whileProcessing = await queue.enqueue("sub-dup", options);
    assert.equal(whileProcessing.enqueued, false);
    assert.equal(whileProcessing.deduplicated, true);
    assert.equal(record.status, "screening");
    assert.equal(record.screeningStatus, "processing");
    assert.equal(record.screeningAttempts, 1);
    assert.equal(record.screeningLeaseToken, "worker-lease");
    assert.equal(processNextCalls, 1);

    record.status = "screened";
    record.screeningStatus = "completed";
    record.screeningLeaseToken = null;

    const whileCompleted = await queue.enqueue("sub-dup", options);
    assert.equal(whileCompleted.enqueued, false);
    assert.equal(whileCompleted.deduplicated, true);
    assert.equal(record.status, "screened");
    assert.equal(record.screeningStatus, "completed");
    assert.equal(record.screeningAttempts, 1);
    assert.equal(processNextCalls, 1);

    // A call site that omits context must resolve the same real key and dedupe.
    findByIdCalls = 0;
    const withoutContext = await queue.enqueue("sub-dup");
    assert.equal(withoutContext.enqueued, false);
    assert.equal(withoutContext.deduplicated, true);
    assert.equal(withoutContext.idempotencyKey, key);
    assert.ok(findByIdCalls >= 1);
    assert.equal(processNextCalls, 1);
  });

  test("re-enqueues when round or rubric changes or force is requested, but never resets active screening", async () => {
    const oldVersion = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.EVENT,
      roundId: null,
      criteria: rubricA,
    });
    const newVersion = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.EVENT,
      roundId: null,
      criteria: rubricB,
    });
    records = [
      createSubmission({
        _id: "sub-change",
        round: "round-1",
        event: "event-1",
        status: "screened",
        screeningStatus: "completed",
        screeningAttempts: 2,
        shortlistStatus: "shortlisted",
        screeningIdempotencyKey: buildScreeningIdempotencyKey(
          "sub-change",
          "round-1",
          oldVersion
        ),
        screeningRubricVersion: oldVersion,
      }),
    ];
    events.set("event-1", { _id: "event-1", evaluationCriteria: rubricB });

    const queue = createQueue();
    let processNextCalls = 0;
    queue.processNext = async () => {
      processNextCalls += 1;
    };

    const rubricChanged = await queue.enqueue("sub-change", {
      roundId: "round-1",
      evaluationCriteria: rubricB,
    });
    assert.equal(rubricChanged.enqueued, true);
    assert.equal(rubricChanged.rubricVersion, newVersion);
    assert.equal(
      rubricChanged.idempotencyKey,
      `sub-change:round-1:${newVersion}`
    );
    const record = records[0];
    assert.equal(record.status, "screening_pending");
    assert.equal(record.screeningStatus, "queued");
    assert.equal(record.screeningAttempts, 0);
    assert.equal(record.shortlistStatus, "pending");
    assert.equal(record.screeningIdempotencyKey, rubricChanged.idempotencyKey);
    assert.equal(processNextCalls, 1);

    record.status = "screened";
    record.screeningStatus = "completed";
    record.screeningAttempts = 1;

    const roundChanged = await queue.enqueue("sub-change", {
      roundId: "round-2",
      evaluationCriteria: rubricB,
    });
    assert.equal(roundChanged.enqueued, true);
    assert.equal(
      roundChanged.idempotencyKey,
      `sub-change:round-2:${newVersion}`
    );
    assert.equal(record.screeningIdempotencyKey, roundChanged.idempotencyKey);

    record.status = "screened";
    record.screeningStatus = "completed";
    record.screeningAttempts = 2;
    record.shortlistStatus = "shortlisted";

    const forced = await queue.enqueue("sub-change", {
      force: true,
      roundId: "round-2",
      evaluationCriteria: rubricB,
    });
    assert.equal(forced.enqueued, true);
    assert.equal(record.status, "screening_pending");
    assert.equal(record.screeningStatus, "queued");
    assert.equal(record.screeningAttempts, 0);
    assert.equal(record.shortlistStatus, "pending");

    record.status = "screening";
    record.screeningStatus = "processing";
    record.screeningAttempts = 1;
    record.screeningLeaseToken = "active-token";

    const active = await queue.enqueue("sub-change", {
      force: true,
      roundId: "round-2",
      evaluationCriteria: rubricB,
    });
    assert.equal(active.enqueued, false);
    assert.equal(active.reason, "active_screening");
    assert.equal(record.status, "screening");
    assert.equal(record.screeningStatus, "processing");
    assert.equal(record.screeningAttempts, 1);
    assert.equal(record.screeningLeaseToken, "active-token");
  });

  test("re-enqueues a failed dead-lettered job and clears its DLQ metadata", async () => {
    const version = computeEffectiveRubricVersion({
      source: RUBRIC_SOURCES.EVENT,
      roundId: null,
      criteria: rubricA,
    });
    const key = buildScreeningIdempotencyKey("sub-failed", "round-1", version);
    records = [
      createSubmission({
        _id: "sub-failed",
        round: "round-1",
        event: "event-1",
        status: "submitted",
        screeningStatus: "failed",
        screeningAttempts: 3,
        screeningFailedAt: new Date(),
        screeningLastError: "Rate limit reached",
        screeningDeadLetter: true,
        screeningDeadLetterAt: new Date(),
        screeningDeadLetterReason: "Rate limit reached",
        screeningDeadLetterMeta: {
          attempts: 3,
          lastErrorCode: "RATE_LIMIT",
          lastErrorStatus: 429,
          failedAt: new Date(),
          idempotencyKey: key,
        },
        screeningIdempotencyKey: key,
        screeningRubricVersion: version,
      }),
    ];
    events.set("event-1", { _id: "event-1", evaluationCriteria: rubricA });

    const queue = createQueue();
    queue.processNext = async () => {};

    const result = await queue.enqueue("sub-failed", {
      roundId: "round-1",
      evaluationCriteria: rubricA,
    });

    assert.equal(result.enqueued, true);
    const record = records[0];
    assert.equal(record.status, "screening_pending");
    assert.equal(record.screeningStatus, "queued");
    assert.equal(record.screeningAttempts, 0);
    assert.equal(record.screeningLastError, null);
    assert.equal(record.screeningFailedAt, null);
    assert.equal(record.screeningDeadLetter, false);
    assert.equal(record.screeningDeadLetterAt, null);
    assert.equal(record.screeningDeadLetterReason, null);
    assert.equal(record.screeningDeadLetterMeta, null);
  });

  test("computes exponential backoff with bounded jitter and a maximum cap", () => {
    const makeQueue = (options = {}) =>
      createQueue({
        retryBaseDelayMs: 1000,
        ...options,
      });

    assert.equal(makeQueue({ randomFn: () => 0.5 }).computeRetryDelayMs(1), 1000);
    assert.equal(makeQueue({ randomFn: () => 0 }).computeRetryDelayMs(1), 800);
    assert.equal(makeQueue({ randomFn: () => 1 }).computeRetryDelayMs(1), 1200);
    assert.equal(
      makeQueue({ randomFn: () => 0.25 }).computeRetryDelayMs(1),
      900
    );
    assert.equal(makeQueue({ randomFn: () => 0.5 }).computeRetryDelayMs(2), 2000);
    assert.equal(makeQueue({ randomFn: () => 0.5 }).computeRetryDelayMs(3), 4000);

    assert.equal(
      makeQueue({ randomFn: () => 0, maxRetryDelayMs: 3000 }).computeRetryDelayMs(
        4
      ),
      3000
    );
    assert.equal(
      makeQueue({ randomFn: () => 1, maxRetryDelayMs: 3000 }).computeRetryDelayMs(
        4
      ),
      3000
    );

    assert.equal(makeQueue({ randomFn: () => 2 }).computeRetryDelayMs(1), 1200);
    assert.equal(makeQueue({ randomFn: () => -1 }).computeRetryDelayMs(1), 800);

    withEnv({ AI_SCREENING_MAX_RETRY_DELAY_MS: "4321" }, () => {
      const queue = new ScreeningQueue({
        autoStart: false,
        autoDrain: false,
        retryBaseDelayMs: 5000,
        randomFn: () => 0.5,
      });
      assert.equal(queue.maxRetryDelayMs, 4321);
      assert.equal(queue.computeRetryDelayMs(1), 4321);
    });
  });

  test("schedules a jittered retry after a non-terminal failure", async () => {
    records = [
      createSubmission({
        _id: "sub-retry",
        status: "screening_pending",
        screeningStatus: "queued",
        screeningAttempts: 0,
      }),
    ];
    let aiCalls = 0;
    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error("Service temporarily unavailable");
    };

    const queue = createQueue({
      maxAttempts: 3,
      retryBaseDelayMs: 1000,
      maxRetryDelayMs: 10_000,
      randomFn: () => 1,
    });

    const before = Date.now();
    await queue.processNext();

    const record = records[0];
    assert.equal(aiCalls, 1);
    assert.equal(record.status, "screening_pending");
    assert.equal(record.screeningStatus, "queued");
    assert.equal(record.screeningAttempts, 1);
    assert.ok(record.screeningRetryAt instanceof Date);
    const delay = record.screeningRetryAt.getTime() - before;
    assert.ok(
      delay >= 1150 && delay <= 1600,
      `expected ~1200ms jittered retry delay, got ${delay}`
    );
    assert.equal(record.screeningFailedAt, null);
    assert.equal(record.screeningDeadLetter, false);
    assert.equal(record.screeningDeadLetterAt, null);
    assert.equal(record.screeningDeadLetterReason, null);
    assert.equal(record.screeningDeadLetterMeta, null);
    assert.match(record.screeningLastError, /temporarily unavailable/);
  });

  test("moves a job to the DLQ with diagnostics when it exhausts the retry budget", async () => {
    const key = "sub-terminal:round-1:rubric-v2";
    records = [
      createSubmission({
        _id: "sub-terminal",
        round: "round-1",
        status: "screening_pending",
        screeningStatus: "queued",
        screeningAttempts: 1,
        screeningIdempotencyKey: key,
        screeningRubricVersion: "rubric-v2",
      }),
    ];
    let aiCalls = 0;
    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw Object.assign(new Error("Rate limit reached"), {
        statusCode: 429,
        code: "RATE_LIMIT",
      });
    };

    const queue = createQueue({ maxAttempts: 2 });
    await queue.processNext();

    assert.equal(aiCalls, 1);
    const record = records[0];
    assert.equal(record.status, "submitted");
    assert.equal(record.screeningStatus, "failed");
    assert.equal(record.screeningAttempts, 2);
    assert.equal(record.screeningRetryAt, null);
    assert.ok(record.screeningFailedAt instanceof Date);
    assert.equal(record.screeningDeadLetter, true);
    assert.ok(record.screeningDeadLetterAt instanceof Date);
    assert.match(record.screeningDeadLetterReason, /Rate limit reached/);
    assert.ok(record.screeningDeadLetterMeta);
    assert.equal(record.screeningDeadLetterMeta.attempts, 2);
    assert.equal(record.screeningDeadLetterMeta.lastErrorCode, "RATE_LIMIT");
    assert.equal(record.screeningDeadLetterMeta.lastErrorStatus, 429);
    assert.ok(record.screeningDeadLetterMeta.failedAt instanceof Date);
    assert.equal(record.screeningDeadLetterMeta.idempotencyKey, key);
    assert.match(record.aiFeedback, /AI Screening Failed after 2 attempts/);
    assert.equal(record.screeningLeaseToken, undefined);
    assert.equal(record.screeningClaimedAt, undefined);
  });

  test("dead-letters an expired final lease with per-job diagnostics", async () => {
    records = [
      createSubmission({
        _id: "sub-lost",
        round: "round-9",
        status: "screening",
        screeningStatus: "processing",
        screeningAttempts: 3,
        screeningClaimedAt: new Date(Date.now() - 10_000),
        screeningLeaseToken: "dead-worker-token",
        screeningIdempotencyKey: "sub-lost:round-9:rubric-xyz",
        screeningRubricVersion: "rubric-xyz",
      }),
    ];
    let aiCalls = 0;
    aiService.evaluateSubmission = async () => {
      aiCalls += 1;
      throw new Error("must not run");
    };

    const queue = createQueue({ maxAttempts: 3, leaseDurationMs: 1000 });
    await queue.processNext();

    assert.equal(aiCalls, 0);
    assert.equal(lastUpdateManyOptions.updatePipeline, true);

    const record = records[0];
    assert.equal(record.status, "submitted");
    assert.equal(record.screeningStatus, "failed");
    assert.equal(record.screeningAttempts, 3);
    assert.equal(record.screeningDeadLetter, true);
    assert.ok(record.screeningDeadLetterAt instanceof Date);
    assert.match(
      record.screeningDeadLetterReason,
      /expired after 3 attempts/
    );
    assert.equal(record.screeningDeadLetterMeta.attempts, 3);
    assert.equal(record.screeningDeadLetterMeta.lastErrorCode, "LEASE_EXPIRED");
    assert.equal(record.screeningDeadLetterMeta.lastErrorStatus, null);
    assert.ok(record.screeningDeadLetterMeta.failedAt instanceof Date);
    assert.equal(
      record.screeningDeadLetterMeta.idempotencyKey,
      "sub-lost:round-9:rubric-xyz"
    );
    assert.equal(record.screeningLeaseToken, undefined);
    assert.equal(record.screeningClaimedAt, undefined);
    assert.equal(record.screeningRetryAt, null);
    assert.match(record.screeningLastError, /expired after 3 attempts/);
  });

  test("skips queue consumption while the circuit is open and resumes through a half-open probe", async () => {
    const breaker = openRouterClient.circuitBreaker;
    const originalThreshold = breaker.failureThreshold;
    const originalCooldown = breaker.cooldownMs;

    try {
      breaker.reset();
      breaker.failureThreshold = 2;
      breaker.cooldownMs = 60_000;

      events.set("event-1", { _id: "event-1", evaluationCriteria: [] });
      records = [
        createSubmission({
          _id: "job-1",
          round: "round-1",
          event: "event-1",
          createdAt: new Date(Date.now() - 2000),
        }),
        createSubmission({
          _id: "job-2",
          round: "round-1",
          event: "event-1",
          createdAt: new Date(Date.now() - 1000),
        }),
      ];

      let createCalls = 0;
      openRouterClient.chat.completions.create = async () => {
        createCalls += 1;
        if (createCalls <= 2) {
          throw Object.assign(new Error("upstream outage"), { status: 503 });
        }
        return {
          choices: [
            { message: { content: JSON.stringify(validEvaluation) } },
          ],
        };
      };

      const queue = createQueue({
        maxAttempts: 3,
        retryBaseDelayMs: 1000,
        maxRetryDelayMs: 10_000,
        randomFn: () => 0.5,
      });

      await queue.processNext();
      const job1 = records.find((record) => record._id === "job-1");
      const job2 = records.find((record) => record._id === "job-2");

      assert.equal(createCalls, 1);
      assert.equal(job1.screeningAttempts, 1);
      assert.equal(job1.status, "screening_pending");
      assert.equal(job1.screeningStatus, "queued");
      assert.equal(breaker.getState().state, CIRCUIT_STATES.CLOSED);

      job1.screeningRetryAt = new Date(Date.now() - 1000);
      await queue.processNext();

      assert.equal(createCalls, 2);
      assert.equal(job1.screeningAttempts, 2);
      assert.equal(job1.status, "screening_pending");
      assert.equal(job1.screeningStatus, "queued");
      assert.equal(breaker.getState().state, CIRCUIT_STATES.OPEN);

      // job-2 is queued and due, but an open breaker must prevent claiming it.
      await queue.processNext();
      assert.equal(createCalls, 2);
      assert.equal(job1.screeningAttempts, 2);
      assert.equal(job2.status, "screening_pending");
      assert.equal(job2.screeningStatus, "queued");
      assert.equal(job2.screeningAttempts, 0);
      assert.equal(job2.screeningLeaseToken, null);
      assert.equal(job2.screeningClaimedAt, null);

      // Keep job-1 parked so only job-2 is claimable after recovery.
      job1.screeningRetryAt = new Date(Date.now() + 60_000);

      // Simulate cooldown elapsing. The queue pre-check must be read-only so
      // the AI call can still acquire the single half-open probe.
      breaker.openedAt = Date.now() - breaker.cooldownMs - 1000;
      assert.equal(breaker.getState().state, CIRCUIT_STATES.HALF_OPEN);
      assert.equal(breaker.getState().halfOpenProbeInFlight, false);

      await queue.processNext();

      assert.equal(createCalls, 3);
      assert.equal(job2.status, "screened");
      assert.equal(job2.screeningStatus, "completed");
      assert.equal(job2.screeningAttempts, 1);
      assert.equal(job2.aiScore, 90);
      assert.equal(breaker.getState().state, CIRCUIT_STATES.CLOSED);
      assert.equal(breaker.getState().halfOpenProbeInFlight, false);
    } finally {
      openRouterClient.chat.completions.create = originals.createCompletion;
      breaker.failureThreshold = originalThreshold;
      breaker.cooldownMs = originalCooldown;
      breaker.reset();
    }
  });
});
