process.env.NODE_ENV = "test";

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const aiService = require("../utils/aiService");
const openRouterClient = require("../utils/openRouterClient");

const originalCreate = openRouterClient.chat.completions.create;

const validEvaluation = {
  technicalScore: 8,
  designScore: 7,
  viabilityScore: 9,
  noveltyScore: 8,
  overallScore: 8,
  domain: "Web Application",
  trackMatch: "Strong match with the web development track.",
  summary: "A useful project with a clear implementation.",
  strengths: ["Good architecture", "Useful features"],
  weaknesses: ["Needs more testing"],
  shortlistRecommendation: true,
  shortlistReason: "Strong overall evaluation.",
};

after(() => {
  openRouterClient.chat.completions.create = originalCreate;
});

describe("AI evaluation response validation", () => {
  test("accepts a valid evaluation response", () => {
    assert.deepEqual(
      aiService.validateEvaluationResponse(validEvaluation),
      validEvaluation
    );
  });

  test("rejects missing required fields", () => {
    const invalid = { ...validEvaluation };
    delete invalid.overallScore;

    assert.throws(
      () => aiService.validateEvaluationResponse(invalid),
      /Invalid AI evaluation response/
    );
  });

  test("rejects scores outside the 1-10 range", () => {
    for (const score of [0, 11, -1]) {
      assert.throws(
        () => aiService.validateEvaluationResponse({
          ...validEvaluation,
          technicalScore: score,
        }),
        /Invalid AI evaluation response/
      );
    }
  });

  test("rejects non-finite numeric scores", () => {
    for (const score of [NaN, Infinity, -Infinity]) {
      assert.throws(
        () => aiService.validateEvaluationResponse({
          ...validEvaluation,
          overallScore: score,
        }),
        /Invalid AI evaluation response/
      );
    }
  });

  test("rejects numeric scores supplied as strings", () => {
    assert.throws(
      () => aiService.validateEvaluationResponse({
        ...validEvaluation,
        technicalScore: "8",
      }),
      /Invalid AI evaluation response/
    );
  });

  test("rejects incorrectly typed descriptive fields", () => {
    assert.throws(
      () => aiService.validateEvaluationResponse({
        ...validEvaluation,
        summary: 123,
      }),
      /Invalid AI evaluation response/
    );
  });

  test("rejects arrays containing non-string values", () => {
    assert.throws(
      () => aiService.validateEvaluationResponse({
        ...validEvaluation,
        strengths: ["Good architecture", 123],
      }),
      /Invalid AI evaluation response/
    );
  });

  test("rejects incorrectly typed boolean fields", () => {
    assert.throws(
      () => aiService.validateEvaluationResponse({
        ...validEvaluation,
        shortlistRecommendation: "true",
      }),
      /Invalid AI evaluation response/
    );
  });

  test("rejects unexpected fields", () => {
    assert.throws(
      () => aiService.validateEvaluationResponse({
        ...validEvaluation,
        unexpectedField: "not allowed",
      }),
      /Invalid AI evaluation response/
    );
  });
});

describe("AI evaluation workflow", () => {
  test("returns compatibility scores derived from validated values", async () => {
    openRouterClient.chat.completions.create = async () => ({
      choices: [{
        message: { content: JSON.stringify(validEvaluation) },
      }],
    });

    const result = await aiService.evaluateSubmission({
      extractedText: "Sample project",
      projectTitle: "Test Project",
      projectDescription: "Test description",
    });

    assert.equal(result.score, 80);
    assert.deepEqual(result.domains, {
      technical: 80,
      design: 70,
      viability: 90,
    });
    assert.equal(result.aiAnalysis.overallScore, 8);
    assert.equal(result.aiAnalysis.noveltyScore, 8);
  });

  test("rejects invalid AI output before returning compatibility scores", async () => {
    openRouterClient.chat.completions.create = async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            ...validEvaluation,
            overallScore: 15,
          }),
        },
      }],
    });

    await assert.rejects(
      () => aiService.evaluateSubmission({
        extractedText: "Sample project",
        projectTitle: "Test Project",
        projectDescription: "Test description",
      }),
      /Invalid AI evaluation response/
    );
  });

  test("rejects malformed JSON from OpenRouter", async () => {
    openRouterClient.chat.completions.create = async () => ({
      choices: [{
        message: { content: "{invalid json" },
      }],
    });

    await assert.rejects(
      () => aiService.evaluateSubmissionText(
        "Sample text",
        "Test Project",
        "Test description"
      ),
      /malformed JSON/
    );
  });
});

describe("AI shortlist batch size handling (#314)", () => {
  test("fails fast on service initialization and module load when AI_SHORTLIST_BATCH_SIZE is negative", () => {
    assert.throws(
      () => new aiService.AIService("-1"),
      /Invalid AI_SHORTLIST_BATCH_SIZE value/
    );

    const configPath = require.resolve("../utils/aiConfig");
    const previous = process.env.AI_SHORTLIST_BATCH_SIZE;
    const savedModule = require.cache[configPath];
    process.env.AI_SHORTLIST_BATCH_SIZE = "-1";
    delete require.cache[configPath];

    try {
      assert.throws(() => require("../utils/aiConfig"), /Invalid AI_SHORTLIST_BATCH_SIZE value/);
    } finally {
      if (previous === undefined) delete process.env.AI_SHORTLIST_BATCH_SIZE;
      else process.env.AI_SHORTLIST_BATCH_SIZE = previous;
      require.cache[configPath] = savedModule;
    }
  });

  test("advances and terminates across all batches for a valid batch size", async () => {
    let calls = 0;
    const ids = [1, 2, 3, 4, 5].map((n) => n.toString(16).padStart(24, "0"));
    openRouterClient.chat.completions.create = async () => {
      calls += 1;
      return {
        choices: [{
          message: {
            content: JSON.stringify({ shortlistedIds: [ids[(calls - 1) * 2]], rationale: `batch ${calls}` }),
          },
        }],
      };
    };

    const service = new aiService.AIService("2");
    const subs = ids.map((id) => ({ _id: id, projectTitle: `Project ${id}` }));
    const result = await service.generateShortlistFromPrompt(subs, "pick best");
    assert.equal(calls, 3);
    assert.deepEqual(result.shortlistedIds, [ids[0], ids[2], ids[4]]);
    assert.equal(result.totalCount, 3);
  });
});

describe("AI shortlist response validation (#374)", () => {
  const ids = ["aaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbb"];
  const unknownId = "cccccccccccccccccccccccc";
  const submissions = ids.map((_id) => ({ _id }));

  function shortlistWith(t, content, candidates = submissions, batchSize = 5) {
    t.mock.method(openRouterClient.chat.completions, "create", async () =>
      content === undefined ? { choices: [] } : { choices: [{ message: { content } }] }
    );
    return new aiService.AIService(batchSize).generateShortlistFromPrompt(candidates, "pick best");
  }

  const response = (shortlistedIds, rationale = "Strong matches.") =>
    JSON.stringify({ shortlistedIds, rationale });
  const invalidResponse = { name: "Error", message: "Invalid AI shortlist response. Please try again.", statusCode: 502, isOperational: true };

  test("keeps valid IDs in model order and discards duplicates and unknown IDs", async (t) => {
    const result = await shortlistWith(t, response([ids[1], unknownId, ids[0].toUpperCase(), ids[1]]));
    assert.deepEqual(result, {
      shortlistedIds: [ids[1], ids[0]],
      rationale: "Strong matches.",
      totalCount: 2,
    });
  });

  test("accepts an explicit empty shortlist and fenced JSON", async (t) => {
    const result = await shortlistWith(t, "```json\n" + response([], "No matches.") + "\n```");
    assert.deepEqual(result, { shortlistedIds: [], rationale: "No matches.", totalCount: 0 });
  });

  test("trims and bounds the combined rationale across batches", async (t) => {
    t.mock.method(openRouterClient.chat.completions, "create", async () => ({
      choices: [{ message: { content: response([], `  ${"x".repeat(2100)}  `) } }],
    }));
    const result = await new aiService.AIService(1).generateShortlistFromPrompt(submissions, "pick best");
    assert.equal(result.rationale, "x".repeat(2000));
  });

  for (const [name, content] of [
    ["a null entry alongside a valid ID", response([ids[0], null])],
    ["an object entry alongside a valid ID", response([ids[0], { id: ids[1] }])],
    ["a numeric entry", response([42])],
    ["a malformed identifier string", response(["not-an-object-id"])],
    ["only unknown IDs", response([unknownId])],
    ["a missing array", JSON.stringify({ rationale: "Missing IDs" })],
    ["a non-array ID value", response(ids[0])],
    ["a missing rationale", JSON.stringify({ shortlistedIds: [] })],
    ["a non-string rationale", response([], { reason: "x" })],
    ["an unexpected property", JSON.stringify({ shortlistedIds: [], rationale: "None", extra: true })],
    ["a null top-level value", "null"],
    ["an array at the top level", "[]"],
    ["malformed JSON", "{invalid json"],
    ["no response content", undefined],
    ["blank response content", "   "],
  ]) {
    test(`rejects ${name} with a controlled provider error`, async (t) => {
      await assert.rejects(() => shortlistWith(t, content), invalidResponse);
    });
  }

  test("rejects the entire result if a later batch returns IDs outside its candidate set", async (t) => {
    t.mock.method(openRouterClient.chat.completions, "create", async () => ({
      choices: [{ message: { content: response([ids[0]]) } }],
    }));
    await assert.rejects(
      () => new aiService.AIService(1).generateShortlistFromPrompt(submissions, "pick best"),
      invalidResponse
    );
  });
});
