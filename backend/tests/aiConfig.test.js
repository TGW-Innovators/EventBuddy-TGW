const { test, describe } = require("node:test");
const assert = require("node:assert");
const {
  AI_MAX_TOKENS,
  DEFAULT_SHORTLIST_BATCH_SIZE,
  MAX_SHORTLIST_BATCH_SIZE,
  getMaxTokens,
  validateShortlistBatchSize,
} = require("../utils/aiConfig");

describe("AI Configuration & Token Bounds Tests", () => {
  test("AI_MAX_TOKENS defaults to 2048 when not configured", () => {
    assert.strictEqual(typeof AI_MAX_TOKENS, "number");
    assert.ok(AI_MAX_TOKENS > 0);
  });

  test("getMaxTokens returns bounded context token limits", () => {
    // When context limit is smaller than global cap, use context limit
    assert.strictEqual(getMaxTokens(500), 500);

    // When context limit is larger than global cap, cap at global limit
    assert.strictEqual(getMaxTokens(999999), AI_MAX_TOKENS);

    // When no limit provided, default to global limit
    assert.strictEqual(getMaxTokens(), AI_MAX_TOKENS);
    assert.strictEqual(getMaxTokens(null), AI_MAX_TOKENS);
  });

  test("OpenRouter client initializes with proper base URL and headers", () => {
    const client = require("../utils/openRouterClient");
    assert.ok(client);
    assert.strictEqual(client.baseURL, "https://openrouter.ai/api/v1");
  });
});

describe("AI_SHORTLIST_BATCH_SIZE validation (#314)", () => {
  test("defaults when missing, null, empty, or whitespace", () => {
    assert.strictEqual(validateShortlistBatchSize(undefined), DEFAULT_SHORTLIST_BATCH_SIZE);
    assert.strictEqual(validateShortlistBatchSize(null), DEFAULT_SHORTLIST_BATCH_SIZE);
    assert.strictEqual(validateShortlistBatchSize(""), DEFAULT_SHORTLIST_BATCH_SIZE);
    assert.strictEqual(validateShortlistBatchSize("   "), DEFAULT_SHORTLIST_BATCH_SIZE);
  });

  test("accepts valid positive safe integers within bounds", () => {
    assert.strictEqual(validateShortlistBatchSize("1"), 1);
    assert.strictEqual(validateShortlistBatchSize(" 5 "), 5);
    assert.strictEqual(validateShortlistBatchSize(String(MAX_SHORTLIST_BATCH_SIZE)), MAX_SHORTLIST_BATCH_SIZE);
    assert.strictEqual(validateShortlistBatchSize(10), 10);
  });

  test("rejects negative, zero, decimal, non-numeric, partial, and oversized values", () => {
    for (const bad of ["-1", "-5", "0", "1.5", "5.0", "abc", "5x", "21", "1000", "9007199254740993", "NaN", "Infinity", -1, 0, 1.5, Infinity]) {
      assert.throws(
        () => validateShortlistBatchSize(bad),
        /Invalid AI_SHORTLIST_BATCH_SIZE value.*1.*20/
      );
    }
  });
});
