process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Round = require("../models/Round");
const aiService = require("../utils/aiService");
const openRouterClient = require("../utils/openRouterClient");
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
