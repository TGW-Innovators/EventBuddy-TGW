process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const Event = require("../models/Event");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const aiService = require("../utils/aiService");
const openRouterClient = require("../utils/openRouterClient");
const { ScreeningQueue } = require("../utils/screeningQueue");
const {
  RUBRIC_SOURCES,
  validateEvaluationCriteria,
  computeRubricVersion,
  createRubricSnapshot,
  resolveEvaluationRubric,
} = require("../utils/rubricResolver");
const {
  buildNextScreeningHistory,
  archiveScreeningResultOnSubmission,
} = require("../utils/screeningHistory");

const validAiPayload = {
  technicalScore: 8,
  designScore: 7,
  viabilityScore: 9,
  noveltyScore: 8,
  overallScore: 8,
  domain: "AI / ML",
  trackMatch: "Strong alignment",
  summary: "Well-engineered submission.",
  strengths: ["Clear architecture"],
  weaknesses: ["Needs more benchmarks"],
  shortlistRecommendation: true,
  shortlistReason: "High impact and solid execution.",
};

describe("Rubric resolver precedence & validation", () => {
  test("selects valid custom rubric from the submission's associated round and preserves weights", async (t) => {
    const eventId = "evt-1";
    const roundId = "rnd-1";
    const roundRubric = [
      { name: " Prototype Depth ", weight: 55, description: " Working demo " },
      { name: "Pitch Clarity", weight: 45, description: "" },
    ];

    t.mock.method(Round, "findOne", async (filter) => {
      assert.equal(filter._id.$eq, roundId);
      assert.equal(filter.event.$eq, eventId);
      return {
        _id: roundId,
        event: eventId,
        rubrics: roundRubric,
      };
    });
    const eventLookup = t.mock.method(Event, "findById", async () => ({
      _id: eventId,
      evaluationCriteria: [{ name: "Event Only", weight: 100, description: "" }],
    }));

    const resolved = await resolveEvaluationRubric({
      event: eventId,
      round: roundId,
    });

    assert.equal(resolved.source, RUBRIC_SOURCES.ROUND);
    assert.equal(resolved.roundId, roundId);
    assert.equal(resolved.eventId, eventId);
    assert.deepEqual(resolved.criteria, [
      { name: "Prototype Depth", weight: 55, description: "Working demo" },
      { name: "Pitch Clarity", weight: 45, description: "" },
    ]);
    assert.match(resolved.version, /^[a-f0-9]{64}$/);
    assert.equal(eventLookup.mock.callCount(), 0);
  });

  test("falls back to event-level evaluationCriteria when round is missing", async (t) => {
    const eventId = "evt-2";
    const roundLookup = t.mock.method(Round, "findOne", async () => null);
    t.mock.method(Event, "findById", async () => ({
      _id: eventId,
      evaluationCriteria: [
        { name: "Technical", weight: 60, description: "Code quality" },
        { name: "Impact", weight: 40, description: "Real-world value" },
      ],
    }));

    const resolved = await resolveEvaluationRubric({
      event: eventId,
      round: null,
    });

    assert.equal(roundLookup.mock.callCount(), 0);
    assert.equal(resolved.source, RUBRIC_SOURCES.EVENT);
    assert.equal(resolved.roundId, null);
    assert.deepEqual(resolved.criteria, [
      { name: "Technical", weight: 60, description: "Code quality" },
      { name: "Impact", weight: 40, description: "Real-world value" },
    ]);
  });

  test("falls back to event-level evaluationCriteria when round rubric is empty or invalid", async (t) => {
    const eventId = "evt-3";
    const eventRubric = [
      { name: "Design", weight: 30, description: "" },
      { name: "Engineering", weight: 70, description: "" },
    ];

    for (const badRubric of [
      [],
      [{ name: "Incomplete", weight: 40, description: "" }],
      [{ name: " ", weight: 100, description: "" }],
      [{ name: "Negative", weight: -5, description: "" }, { name: "Rest", weight: 105, description: "" }],
      [{ name: "Missing weight" }],
    ]) {
      t.mock.method(Round, "findOne", async () => ({
        _id: "rnd-bad",
        event: eventId,
        rubrics: badRubric,
      }));
      t.mock.method(Event, "findById", async () => ({
        _id: eventId,
        evaluationCriteria: eventRubric,
      }));

      const resolved = await resolveEvaluationRubric({
        event: eventId,
        round: "rnd-bad",
      });

      assert.equal(resolved.source, RUBRIC_SOURCES.EVENT);
      assert.equal(resolved.roundId, null);
      assert.deepEqual(resolved.criteria, eventRubric);
      t.mock.restoreAll();
    }
  });

  test("falls back to default rubric without inventing criteria when round and event rubrics are absent or invalid", async (t) => {
    t.mock.method(Round, "findOne", async () => ({
      _id: "rnd-empty",
      event: "evt-4",
      rubrics: [],
    }));
    t.mock.method(Event, "findById", async () => ({
      _id: "evt-4",
      evaluationCriteria: [{ name: "Broken", weight: 20 }],
    }));

    const resolved = await resolveEvaluationRubric({
      event: "evt-4",
      round: "rnd-empty",
    });

    assert.equal(resolved.source, RUBRIC_SOURCES.DEFAULT);
    assert.equal(resolved.roundId, null);
    assert.deepEqual(resolved.criteria, []);
    assert.match(resolved.version, /^[a-f0-9]{64}$/);
  });

  test("blocks cross-event round rubric leakage when round belongs to a different event", async (t) => {
    t.mock.method(Round, "findOne", async () => ({
      _id: "rnd-foreign",
      event: "evt-other",
      rubrics: [{ name: "Foreign Secret", weight: 100, description: "" }],
    }));
    t.mock.method(Event, "findById", async () => ({
      _id: "evt-owner",
      evaluationCriteria: [{ name: "Owner Criterion", weight: 100, description: "" }],
    }));

    const resolved = await resolveEvaluationRubric({
      event: "evt-owner",
      round: "rnd-foreign",
    });

    assert.equal(resolved.source, RUBRIC_SOURCES.EVENT);
    assert.equal(resolved.roundId, null);
    assert.deepEqual(resolved.criteria, [
      { name: "Owner Criterion", weight: 100, description: "" },
    ]);

    // Also test populated foreign round object directly on submission
    const populatedForeign = await resolveEvaluationRubric({
      event: { _id: "evt-owner", evaluationCriteria: [] },
      round: {
        _id: "rnd-foreign",
        event: "evt-other",
        rubrics: [{ name: "Foreign Secret", weight: 100, description: "" }],
      },
    });
    assert.equal(populatedForeign.source, RUBRIC_SOURCES.DEFAULT);
    assert.deepEqual(populatedForeign.criteria, []);
  });

  test("rejects round rubric when submission has no event reference", async () => {
    const resolved = await resolveEvaluationRubric({
      round: {
        _id: "rnd-1",
        event: "evt-1",
        rubrics: [{ name: "Criterion", weight: 100, description: "" }],
      },
    });

    assert.equal(resolved.source, RUBRIC_SOURCES.DEFAULT);
    assert.equal(resolved.roundId, null);
    assert.deepEqual(resolved.criteria, []);
  });

  test("assigns distinguishable deterministic versions across rounds, sources, and rubric edits", () => {
    const baseCriteria = [
      { name: "Technical", description: "Code", weight: 50 },
      { name: "UX", description: "Design", weight: 50 },
    ];
    const editedCriteria = [
      { name: "Technical", description: "Code", weight: 70 },
      { name: "UX", description: "Design", weight: 30 },
    ];

    const vR1A = computeRubricVersion({ source: "round", roundId: "r1", criteria: baseCriteria });
    const vR1B = computeRubricVersion({ source: "round", roundId: "r1", criteria: baseCriteria });
    const vR1Edited = computeRubricVersion({ source: "round", roundId: "r1", criteria: editedCriteria });
    const vR2 = computeRubricVersion({ source: "round", roundId: "r2", criteria: baseCriteria });
    const vEvent = computeRubricVersion({ source: "event", roundId: null, criteria: baseCriteria });
    const vDefault = computeRubricVersion({ source: "default", roundId: null, criteria: [] });

    assert.equal(vR1A, vR1B);
    assert.notEqual(vR1A, vR1Edited);
    assert.notEqual(vR1A, vR2);
    assert.notEqual(vR1A, vEvent);
    assert.notEqual(vEvent, vDefault);
  });

  test("createRubricSnapshot deep-clones criteria so later mutations do not affect snapshot", () => {
    const resolved = {
      source: "round",
      roundId: "r1",
      eventId: "e1",
      criteria: [{ name: "Architecture", description: "Initial", weight: 100 }],
      version: "abc",
    };

    const snapshot = createRubricSnapshot(resolved);
    resolved.criteria[0].weight = 10;
    resolved.criteria[0].description = "Mutated";

    assert.deepEqual(snapshot.criteria, [
      { name: "Architecture", description: "Initial", weight: 100 },
    ]);
  });

  test("validateEvaluationCriteria preserves zero/decimal weights and rejects invalid totals", () => {
    const valid = validateEvaluationCriteria(
      [
        { name: "Bonus", weight: 0 },
        { name: "Core", weight: "33.5", description: "Main" },
        { name: "Demo", weight: 66.5 },
      ],
      { allowEmpty: false }
    );
    assert.equal(valid.valid, true);
    assert.deepEqual(valid.criteria, [
      { name: "Bonus", description: "", weight: 0 },
      { name: "Core", description: "Main", weight: 33.5 },
      { name: "Demo", description: "", weight: 66.5 },
    ]);

    const invalidTotal = validateEvaluationCriteria([{ name: "Only", weight: 50 }], {
      allowEmpty: false,
    });
    assert.equal(invalidTotal.valid, false);
    assert.equal(invalidTotal.reason, "invalid_weight_sum");
  });
});

describe("AIService round-aware prompt construction & snapshot output", () => {
  test("injects resolved round rubric weights into OpenRouter prompt and returns snapshot", async (t) => {
    let capturedPrompt = "";
    t.mock.method(openRouterClient.chat.completions, "create", async (req) => {
      capturedPrompt = req.messages[1].content;
      return {
        choices: [{ message: { content: JSON.stringify(validAiPayload) } }],
      };
    });
    t.mock.method(Round, "findOne", async () => ({
      _id: "round-finals",
      event: "evt-10",
      rubrics: [
        { name: "Production Readiness", weight: 70, description: "Deployment & tests" },
        { name: "Live Demo", weight: 30, description: "Presentation" },
      ],
    }));
    t.mock.method(Event, "findById", async () => ({
      _id: "evt-10",
      evaluationCriteria: [{ name: "Event Rubric", weight: 100, description: "Should not be used" }],
    }));

    const result = await aiService.evaluateSubmission(
      {
        event: "evt-10",
        round: "round-finals",
        projectTitle: "Smart Grid",
        projectDescription: "Energy balancer",
        extractedText: "Detailed architecture doc.",
      },
      "CleanTech"
    );

    assert.match(capturedPrompt, /Production Readiness \(70% weight\): Deployment & tests/);
    assert.match(capturedPrompt, /Live Demo \(30% weight\): Presentation/);
    assert.doesNotMatch(capturedPrompt, /Event Rubric/);
    assert.equal(result.score, 80);
    assert.equal(result.rubricSnapshot.source, "round");
    assert.equal(result.rubricSnapshot.roundId, "round-finals");
    assert.deepEqual(result.aiAnalysis.rubricSnapshot, result.rubricSnapshot);
    assert.ok(result.aiAnalysis.screeningRunId);
  });

  test("omits custom rubric section when falling back to default rubric", async (t) => {
    let capturedPrompt = "";
    t.mock.method(openRouterClient.chat.completions, "create", async (req) => {
      capturedPrompt = req.messages[1].content;
      return {
        choices: [{ message: { content: JSON.stringify(validAiPayload) } }],
      };
    });

    const result = await aiService.evaluateSubmission({
      projectTitle: "Legacy Submission",
      projectDescription: "No event or round",
      extractedText: "Legacy content",
    });

    assert.doesNotMatch(capturedPrompt, /Custom Evaluation Rubric/);
    assert.equal(result.rubricSnapshot.source, "default");
    assert.deepEqual(result.rubricSnapshot.criteria, []);
  });
});

describe("Screening history archiving & idempotency", () => {
  test("archives legacy analysis without snapshot metadata and avoids duplicates on retries", () => {
    const legacyScreenedAt = new Date("2026-01-10T10:00:00.000Z");
    const submission = {
      aiScore: 70,
      aiAnalysis: {
        technicalScore: 7,
        designScore: 7,
        viabilityScore: 7,
        noveltyScore: 7,
        overallScore: 7,
        summary: "Legacy screening",
        screenedAt: legacyScreenedAt,
        screeningHistory: [],
      },
    };

    assert.equal(archiveScreeningResultOnSubmission(submission), true);
    assert.equal(submission.aiAnalysis.screeningHistory.length, 1);
    assert.equal(submission.aiAnalysis.screeningHistory[0].rubricSnapshot, null);
    assert.equal(submission.aiAnalysis.screeningHistory[0].aiScore, 70);

    // Retry before worker runs must not duplicate
    assert.equal(archiveScreeningResultOnSubmission(submission), false);
    assert.equal(submission.aiAnalysis.screeningHistory.length, 1);
  });

  test("preserves distinct runs even when screenedAt timestamps match via screeningRunId", () => {
    const sharedDate = new Date("2026-02-01T12:00:00.000Z");
    const submission = {
      aiScore: 80,
      aiAnalysis: {
        overallScore: 8,
        summary: "Run 2",
        screenedAt: sharedDate,
        screeningRunId: "run-2",
        rubricSnapshot: {
          source: "round",
          roundId: "r1",
          eventId: "e1",
          version: "hash-2",
          criteria: [{ name: "New", description: "", weight: 100 }],
          resolvedAt: sharedDate,
        },
        screeningHistory: [
          {
            overallScore: 7,
            summary: "Run 1",
            screenedAt: sharedDate,
            screeningRunId: "run-1",
            rubricSnapshot: {
              source: "round",
              roundId: "r1",
              eventId: "e1",
              version: "hash-1",
              criteria: [{ name: "Old", description: "", weight: 100 }],
              resolvedAt: sharedDate,
            },
          },
        ],
      },
    };

    const nextHistory = buildNextScreeningHistory(submission);
    assert.equal(nextHistory.length, 2);
    assert.equal(nextHistory[0].rubricSnapshot.version, "hash-1");
    assert.equal(nextHistory[1].rubricSnapshot.version, "hash-2");
  });
});

describe("Rubric resolver database error propagation & screening queue retry", () => {
  test("genuinely missing round record falls back to event evaluationCriteria", async (t) => {
    const eventId = "evt-missing-round";
    const eventCriteria = [
      { name: "Architecture", weight: 60, description: "System design" },
      { name: "Impact", weight: 40, description: "User value" },
    ];

    t.mock.method(Round, "findOne", async () => null);
    t.mock.method(Event, "findById", async () => ({
      _id: eventId,
      evaluationCriteria: eventCriteria,
    }));

    const resolved = await resolveEvaluationRubric({
      event: eventId,
      round: "rnd-deleted",
    });

    assert.equal(resolved.source, RUBRIC_SOURCES.EVENT);
    assert.equal(resolved.roundId, null);
    assert.deepEqual(resolved.criteria, eventCriteria);
  });

  test("genuinely missing event record falls back to default rubric", async (t) => {
    t.mock.method(Round, "findOne", async () => null);
    t.mock.method(Event, "findById", async () => null);

    const resolved = await resolveEvaluationRubric({
      event: "evt-deleted",
      round: "rnd-deleted",
    });

    assert.equal(resolved.source, RUBRIC_SOURCES.DEFAULT);
    assert.equal(resolved.roundId, null);
    assert.deepEqual(resolved.criteria, []);
  });

  test("propagates round database lookup failure instead of falling back to event or default criteria", async (t) => {
    const dbError = Object.assign(new Error("MongoDB connection timeout during round lookup"), {
      name: "MongoNetworkError",
    });
    t.mock.method(Round, "findOne", async () => {
      throw dbError;
    });
    const eventLookup = t.mock.method(Event, "findById", async () => ({
      _id: "evt-db-err",
      evaluationCriteria: [{ name: "Fallback Criterion", weight: 100, description: "" }],
    }));

    await assert.rejects(
      () =>
        resolveEvaluationRubric({
          event: "evt-db-err",
          round: "rnd-db-err",
        }),
      (err) => err === dbError
    );
    assert.equal(eventLookup.mock.callCount(), 0);
  });

  test("propagates event database lookup failure instead of falling back to default rubric", async (t) => {
    const dbError = Object.assign(new Error("MongoDB read failure during event lookup"), {
      name: "MongoServerError",
    });
    t.mock.method(Round, "findOne", async () => ({
      _id: "rnd-empty-db-err",
      event: "evt-db-err-2",
      rubrics: [],
    }));
    t.mock.method(Event, "findById", async () => {
      throw dbError;
    });

    await assert.rejects(
      () =>
        resolveEvaluationRubric({
          event: "evt-db-err-2",
          round: "rnd-empty-db-err",
        }),
      (err) => err === dbError
    );
  });

  test("failed rubric database lookup prevents AI evaluation from running or completing", async (t) => {
    const roundDbError = new Error("Primary node unavailable");
    t.mock.method(Round, "findOne", async () => {
      throw roundDbError;
    });
    const aiCall = t.mock.method(openRouterClient.chat.completions, "create", async () => {
      throw new Error("OpenRouter must not be called when rubric lookup fails");
    });

    await assert.rejects(
      () =>
        aiService.evaluateSubmission(
          {
            event: "evt-eval-fail",
            round: "rnd-eval-fail",
            projectTitle: "Test Project",
            projectDescription: "Desc",
            extractedText: "Extracted text",
          },
          "General"
        ),
      /Primary node unavailable/
    );
    assert.equal(aiCall.mock.callCount(), 0);

    t.mock.restoreAll();

    const eventDbError = new Error("Event query socket closed");
    t.mock.method(Event, "findById", async () => {
      throw eventDbError;
    });
    const aiCallAfterEventErr = t.mock.method(
      openRouterClient.chat.completions,
      "create",
      async () => {
        throw new Error("OpenRouter must not be called when event lookup fails");
      }
    );

    await assert.rejects(
      () =>
        aiService.evaluateSubmission(
          {
            event: "evt-eval-fail-2",
            round: null,
            projectTitle: "Test Project 2",
            projectDescription: "Desc",
            extractedText: "Extracted text",
          },
          "General"
        ),
      /Event query socket closed/
    );
    assert.equal(aiCallAfterEventErr.mock.callCount(), 0);
  });

  test("screening queue records rubric lookup DB failures, schedules retry, and completes with round rubric on recovery", async (t) => {
    const doc = {
      _id: "sub-db-retry-1",
      event: "evt-queue-1",
      round: "rnd-queue-1",
      track: null,
      projectTitle: "Resilient Project",
      projectDescription: "Tests DB lookup failure retry",
      fileUrl: "https://files.example.test/resilient.pdf",
      fileName: "resilient.pdf",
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
    };

    const matchesFilter = (record, filter) =>
      Object.entries(filter).every(([key, expected]) => {
        if (key === "$and") return expected.every((clause) => matchesFilter(record, clause));
        if (key === "$or") return expected.some((clause) => matchesFilter(record, clause));
        const actual = record[key];
        if (expected && typeof expected === "object" && !(expected instanceof Date)) {
          return Object.entries(expected).every(([op, val]) => {
            if (op === "$lte") return actual != null && new Date(actual).getTime() <= new Date(val).getTime();
            if (op === "$lt") return actual != null && actual < val;
            if (op === "$gte") return actual != null && actual >= val;
            if (op === "$exists") return Object.prototype.hasOwnProperty.call(record, key) === val;
            return false;
          });
        }
        if (expected === null) return actual == null;
        return String(actual) === String(expected);
      });

    const applyDocUpdate = (record, update) => {
      Object.assign(record, update.$set || {});
      for (const [key, inc] of Object.entries(update.$inc || {})) {
        record[key] = (record[key] || 0) + inc;
      }
      for (const key of Object.keys(update.$unset || {})) {
        delete record[key];
      }
    };

    t.mock.method(Submission, "updateMany", async () => ({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
    }));
    t.mock.method(Submission, "updateOne", async () => ({
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: 1,
    }));
    t.mock.method(Submission, "findOneAndUpdate", async (filter, update) => {
      if (!matchesFilter(doc, filter)) return null;
      applyDocUpdate(doc, update);
      return doc;
    });
    t.mock.method(axios, "get", async () => ({
      data: Buffer.from("mock pdf content"),
    }));

    let roundLookupAttempts = 0;
    t.mock.method(Round, "findOne", async () => {
      roundLookupAttempts += 1;
      if (roundLookupAttempts === 1) {
        throw new Error("Transient DB error fetching round rubric");
      }
      return {
        _id: "rnd-queue-1",
        event: "evt-queue-1",
        rubrics: [
          { name: "Round Rigor", weight: 70, description: "Deep verification" },
          { name: "Clarity", weight: 30, description: "Clear writeup" },
        ],
      };
    });
    const eventLookup = t.mock.method(Event, "findById", async () => ({
      _id: "evt-queue-1",
      evaluationCriteria: [{ name: "Wrong Event Fallback", weight: 100, description: "" }],
    }));

    let capturedPrompt = "";
    const aiCall = t.mock.method(
      openRouterClient.chat.completions,
      "create",
      async (req) => {
        capturedPrompt = req.messages[1].content;
        return {
          choices: [{ message: { content: JSON.stringify(validAiPayload) } }],
        };
      }
    );

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Extracted deliverable text for retry test.",
        error: null,
      }),
      leaseDurationMs: 5000,
      heartbeatIntervalMs: 2000,
      retryBaseDelayMs: 60000,
      maxAttempts: 3,
    });

    // Attempt 1: Round DB lookup fails -> queue records retryable failure without calling AI
    await queue.processNext();

    assert.equal(roundLookupAttempts, 1);
    assert.equal(eventLookup.mock.callCount(), 0);
    assert.equal(aiCall.mock.callCount(), 0);
    assert.equal(doc.status, "screening_pending");
    assert.equal(doc.screeningStatus, "queued");
    assert.equal(doc.screeningAttempts, 1);
    assert.ok(doc.screeningRetryAt instanceof Date);
    assert.ok(doc.screeningRetryAt.getTime() > Date.now());
    assert.match(doc.screeningLastError, /Transient DB error fetching round rubric/);
    assert.match(doc.aiFeedback, /retry is scheduled/i);
    assert.equal(doc.aiAnalysis, undefined);

    // Make retry due, then run Attempt 2: DB recovers and completes evaluation with round rubric
    doc.screeningRetryAt = new Date(Date.now() - 1000);
    await queue.processNext();

    assert.equal(roundLookupAttempts, 2);
    assert.equal(eventLookup.mock.callCount(), 0);
    assert.equal(aiCall.mock.callCount(), 1);
    assert.equal(doc.status, "screened");
    assert.equal(doc.screeningStatus, "completed");
    assert.equal(doc.screeningAttempts, 2);
    assert.equal(doc.screeningLastError, null);
    assert.equal(doc.aiAnalysis.rubricSnapshot.source, "round");
    assert.equal(doc.aiAnalysis.rubricSnapshot.roundId, "rnd-queue-1");
    assert.match(capturedPrompt, /Round Rigor \(70% weight\): Deep verification/);
    assert.doesNotMatch(capturedPrompt, /Wrong Event Fallback/);
  });

  test("screening queue transitions to terminal failed state when rubric DB lookup fails through maxAttempts", async (t) => {
    const doc = {
      _id: "sub-db-terminal-1",
      event: "evt-terminal-1",
      round: null,
      track: null,
      projectTitle: "Terminal DB Failure",
      projectDescription: "Tests terminal failure on persistent DB outage",
      fileUrl: "https://files.example.test/terminal.pdf",
      fileName: "terminal.pdf",
      status: "screening_pending",
      shortlistStatus: "pending",
      screeningStatus: "queued",
      screeningAttempts: 1,
      screeningClaimedAt: null,
      screeningLeaseToken: null,
      screeningRetryAt: new Date(Date.now() - 1000),
      screeningLastError: null,
      screeningFailedAt: null,
      createdAt: new Date(Date.now() - 1000),
    };

    t.mock.method(Submission, "updateMany", async () => ({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
    }));
    t.mock.method(Submission, "updateOne", async () => ({
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: 1,
    }));
    t.mock.method(Submission, "findOneAndUpdate", async (filter, update) => {
      if (filter._id && String(filter._id) !== doc._id) return null;
      Object.assign(doc, update.$set || {});
      for (const [key, inc] of Object.entries(update.$inc || {})) {
        doc[key] = (doc[key] || 0) + inc;
      }
      for (const key of Object.keys(update.$unset || {})) {
        delete doc[key];
      }
      return doc;
    });
    t.mock.method(axios, "get", async () => ({
      data: Buffer.from("mock pdf content"),
    }));
    t.mock.method(Event, "findById", async () => {
      throw new Error("Persistent event database failure");
    });
    const aiCall = t.mock.method(openRouterClient.chat.completions, "create", async () => {
      throw new Error("OpenRouter must not run");
    });

    const queue = new ScreeningQueue({
      autoStart: false,
      autoDrain: false,
      extractText: async () => ({
        success: true,
        text: "Extracted text",
        error: null,
      }),
      leaseDurationMs: 5000,
      heartbeatIntervalMs: 2000,
      retryBaseDelayMs: 60000,
      maxAttempts: 2,
    });

    await queue.processNext();

    assert.equal(aiCall.mock.callCount(), 0);
    assert.equal(doc.status, "submitted");
    assert.equal(doc.screeningStatus, "failed");
    assert.equal(doc.screeningAttempts, 2);
    assert.ok(doc.screeningFailedAt instanceof Date);
    assert.equal(doc.screeningRetryAt, null);
    assert.match(doc.screeningLastError, /Persistent event database failure/);
    assert.match(doc.aiFeedback, /AI Screening Failed after 2 attempts/);
  });
});
