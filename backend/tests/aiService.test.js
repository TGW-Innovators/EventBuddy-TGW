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
  test("fails fast before calling OpenRouter when AI_SHORTLIST_BATCH_SIZE is negative", async () => {
    const previous = process.env.AI_SHORTLIST_BATCH_SIZE;
    process.env.AI_SHORTLIST_BATCH_SIZE = "-1";
    let calls = 0;
    openRouterClient.chat.completions.create = async () => {
      calls += 1;
      return { choices: [{ message: { content: JSON.stringify({ shortlistedIds: [], rationale: "ok" }) } }] };
    };

    try {
      await assert.rejects(
        () => aiService.generateShortlistFromPrompt([{ _id: "s1", projectTitle: "A" }], "pick best"),
        /Invalid AI_SHORTLIST_BATCH_SIZE value/
      );
      assert.equal(calls, 0);
    } finally {
      if (previous === undefined) delete process.env.AI_SHORTLIST_BATCH_SIZE;
      else process.env.AI_SHORTLIST_BATCH_SIZE = previous;
    }
  });

  test("advances and terminates across all batches for a valid batch size", async () => {
    const previous = process.env.AI_SHORTLIST_BATCH_SIZE;
    process.env.AI_SHORTLIST_BATCH_SIZE = "2";
    let calls = 0;
    openRouterClient.chat.completions.create = async () => {
      calls += 1;
      return {
        choices: [{
          message: {
            content: JSON.stringify({ shortlistedIds: [`id-${calls}`], rationale: `batch ${calls}` }),
          },
        }],
      };
    };

    try {
      const subs = [1, 2, 3, 4, 5].map((n) => ({ _id: `sub-${n}`, projectTitle: `Project ${n}` }));
      const result = await aiService.generateShortlistFromPrompt(subs, "pick best");
      assert.equal(calls, 3);
      assert.deepEqual(result.shortlistedIds, ["id-1", "id-2", "id-3"]);
      assert.equal(result.totalCount, 3);
    } finally {
      if (previous === undefined) delete process.env.AI_SHORTLIST_BATCH_SIZE;
      else process.env.AI_SHORTLIST_BATCH_SIZE = previous;
    }
  });
});
