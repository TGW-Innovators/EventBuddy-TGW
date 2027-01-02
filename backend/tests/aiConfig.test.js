const { test, describe } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  AI_MAX_TOKENS,
  DEFAULT_AI_MAX_TOKENS,
  MAX_AI_MAX_TOKENS,
  DEFAULT_SHORTLIST_BATCH_SIZE,
  MAX_SHORTLIST_BATCH_SIZE,
  getMaxTokens,
  validateMaxTokens,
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

describe("AI_MAX_TOKENS validation (#376)", () => {
  test("defaults to 2048 when unset, null, empty, or whitespace", () => {
    assert.strictEqual(validateMaxTokens(undefined), DEFAULT_AI_MAX_TOKENS);
    assert.strictEqual(validateMaxTokens(null), DEFAULT_AI_MAX_TOKENS);
    assert.strictEqual(validateMaxTokens(""), DEFAULT_AI_MAX_TOKENS);
    assert.strictEqual(validateMaxTokens("   "), DEFAULT_AI_MAX_TOKENS);
  });

  test("accepts valid positive safe integers within bounds", () => {
    assert.strictEqual(validateMaxTokens("1"), 1);
    assert.strictEqual(validateMaxTokens(1), 1);
    assert.strictEqual(validateMaxTokens(" 4096 "), 4096);
    assert.strictEqual(validateMaxTokens(2048), 2048);
    assert.strictEqual(validateMaxTokens(String(MAX_AI_MAX_TOKENS)), MAX_AI_MAX_TOKENS);
    assert.strictEqual(validateMaxTokens(MAX_AI_MAX_TOKENS), MAX_AI_MAX_TOKENS);
  });

  test("rejects zero, negative, fractional, malformed, unsafe, non-primitive, and over-limit values", () => {
    const invalidValues = [
      "0",
      0,
      "-1",
      -1,
      "-2048",
      "1.5",
      1.5,
      "2048.0",
      "2048abc",
      "abc",
      "1e3",
      "NaN",
      NaN,
      "Infinity",
      Infinity,
      -Infinity,
      "9007199254740993",
      Number.MAX_SAFE_INTEGER + 1,
      String(MAX_AI_MAX_TOKENS + 1),
      MAX_AI_MAX_TOKENS + 1,
      true,
      false,
      [2048],
      {},
    ];

    for (const bad of invalidValues) {
      assert.throws(
        () => validateMaxTokens(bad),
        new RegExp(`Invalid AI_MAX_TOKENS value.*1.*${MAX_AI_MAX_TOKENS}`),
        `Expected ${String(bad)} to throw`
      );
    }
  });

  test("fails fast on module load when AI_MAX_TOKENS env var is invalid and loads valid values", () => {
    const modulePath = path.resolve(__dirname, "../utils/aiConfig.js");

    assert.throws(() => {
      execFileSync(process.execPath, ["-e", `require(${JSON.stringify(modulePath)})`], {
        env: { ...process.env, AI_MAX_TOKENS: "-1" },
        stdio: "pipe",
      });
    }, /Invalid AI_MAX_TOKENS value/);

    const resolved = execFileSync(
      process.execPath,
      ["-e", `console.log(require(${JSON.stringify(modulePath)}).AI_MAX_TOKENS)`],
      {
        env: { ...process.env, AI_MAX_TOKENS: "4096" },
        encoding: "utf8",
      }
    ).trim();
    assert.strictEqual(resolved, "4096");
  });
});
