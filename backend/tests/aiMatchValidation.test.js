const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const {
  MAX_REASON_LENGTH,
  MAX_ADVICE_LENGTH,
  parseAiJson,
  sanitizeAiMatchResult,
} = require("../utils/aiMatchValidation");

const CANDIDATES = ["req-1", "req-2", "req-3"];

function match(id, compatibilityScore = 80, reason = "Complementary skills.") {
  return { id, compatibilityScore, reason };
}

describe("AI teammate match validation (#193)", () => {
  test("keeps valid matches for supplied candidates in model order", () => {
    const result = sanitizeAiMatchResult(
      { rankedMatches: [match("req-2", 91), match("req-1", 75)], overallAdvice: "Meet early." },
      CANDIDATES
    );

    assert.deepEqual(result, {
      rankedMatches: [match("req-2", 91), match("req-1", 75)],
      overallAdvice: "Meet early.",
    });
  });

  test("discards ids that were not in the supplied candidate set", () => {
    const result = sanitizeAiMatchResult(
      { rankedMatches: [match("req-1"), match("invented-id"), match("req-999")] },
      CANDIDATES
    );

    assert.deepEqual(result.rankedMatches.map((m) => m.id), ["req-1"]);
  });

  test("keeps only the first occurrence of a duplicate id", () => {
    const result = sanitizeAiMatchResult(
      { rankedMatches: [match("req-1", 90, "First"), match("req-1", 10, "Second"), match("req-2")] },
      CANDIDATES
    );

    assert.deepEqual(result.rankedMatches, [match("req-1", 90, "First"), match("req-2")]);
  });

  test("drops matches with invalid, non-finite or out-of-range scores", () => {
    const result = sanitizeAiMatchResult(
      {
        rankedMatches: [
          match("req-1", 0),
          match("req-1", 101),
          match("req-1", -5),
          match("req-1", "95"),
          match("req-1", null),
          { id: "req-1", reason: "No score" },
          match("req-2", 100),
          match("req-3", 1),
        ],
      },
      CANDIDATES
    );

    assert.deepEqual(result.rankedMatches.map((m) => [m.id, m.compatibilityScore]), [
      ["req-2", 100],
      ["req-3", 1],
    ]);
  });

  test("rounds fractional scores to whole numbers", () => {
    const result = sanitizeAiMatchResult({ rankedMatches: [match("req-1", 87.6)] }, CANDIDATES);

    assert.equal(result.rankedMatches[0].compatibilityScore, 88);
  });

  test("drops malformed entries inside rankedMatches", () => {
    const result = sanitizeAiMatchResult(
      {
        rankedMatches: [
          null,
          "req-1",
          42,
          ["req-1", 90],
          { id: 123, compatibilityScore: 90, reason: "Numeric id" },
          { id: "req-1", compatibilityScore: 90, reason: "" },
          { id: "req-1", compatibilityScore: 90, reason: { text: "object" } },
          match("req-2"),
        ],
      },
      CANDIDATES
    );

    assert.deepEqual(result.rankedMatches.map((m) => m.id), ["req-2"]);
  });

  test("passes through only id, compatibilityScore and reason", () => {
    const result = sanitizeAiMatchResult(
      {
        rankedMatches: [
          { ...match("req-1"), participant: { name: "Spoofed" }, isAdmin: true, email: "x@example.test" },
        ],
      },
      CANDIDATES
    );

    assert.deepEqual(Object.keys(result.rankedMatches[0]).sort(), ["compatibilityScore", "id", "reason"]);
  });

  test("trims and bounds reason and overallAdvice lengths", () => {
    const longText = "x".repeat(MAX_REASON_LENGTH + 200);
    const result = sanitizeAiMatchResult(
      {
        rankedMatches: [match("req-1", 80, `  ${longText}  `)],
        overallAdvice: "y".repeat(MAX_ADVICE_LENGTH + 50),
      },
      CANDIDATES
    );

    assert.equal(result.rankedMatches[0].reason.length, MAX_REASON_LENGTH);
    assert.equal(result.overallAdvice.length, MAX_ADVICE_LENGTH);
  });

  test("replaces missing or invalid overallAdvice with an empty string", () => {
    for (const overallAdvice of [undefined, null, 42, "   ", ["advice"]]) {
      const result = sanitizeAiMatchResult({ rankedMatches: [], overallAdvice }, CANDIDATES);
      assert.equal(result.overallAdvice, "");
    }
  });

  test("returns null when rankedMatches is missing or not an array", () => {
    for (const value of [
      null,
      undefined,
      "text",
      [],
      {},
      { rankedMatches: "req-1" },
      { rankedMatches: { id: "req-1" } },
      { rankedMatches: null },
    ]) {
      assert.equal(sanitizeAiMatchResult(value, CANDIDATES), null);
    }
  });

  test("parseAiJson accepts plain or fenced JSON and rejects malformed content", () => {
    assert.deepEqual(parseAiJson('{"rankedMatches":[]}'), { rankedMatches: [] });
    assert.deepEqual(parseAiJson('```json\n{"rankedMatches":[]}\n```'), { rankedMatches: [] });
    assert.deepEqual(parseAiJson('```\n{"rankedMatches":[]}\n```'), { rankedMatches: [] });
    assert.equal(parseAiJson("not json"), null);
    assert.equal(parseAiJson('{"rankedMatches": ['), null);
    assert.equal(parseAiJson(undefined), null);
    assert.equal(parseAiJson(null), null);
  });
});
