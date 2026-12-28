import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  aiUsagePolicy,
  extractAiUsage,
  formatAiQuotaError,
  formatRetryWait,
  formatTokenCount,
  getSecondsUntilReset,
} from "../src/utils/aiUsage.js";

describe("AI usage frontend helpers", () => {
  test("shared policy defaults define all four synchronous AI endpoints", () => {
    assert.equal(aiUsagePolicy.policyId, "shared_ai_usage_v1");
    assert.deepEqual(Object.keys(aiUsagePolicy.endpoints).sort(), [
      "ai_shortlisting",
      "form_generation",
      "idea_generation",
      "teammate_suggestions",
    ]);
  });

  test("extractAiUsage prefers JSON payload and falls back to X-AI-Quota headers", () => {
    const payloadUsage = { feature: "form_generation", limits: { requests: { limit: 10, used: 2, remaining: 8 } } };
    assert.equal(extractAiUsage({ data: { aiUsage: payloadUsage } }), payloadUsage);

    const headerUsage = extractAiUsage({
      status: 429,
      data: {},
      headers: {
        "x-ai-quota-feature": "ai_shortlisting",
        "x-ai-quota-limit-requests": "10",
        "x-ai-quota-remaining-requests": "0",
        "x-ai-quota-limit-tokens": "40000",
        "x-ai-quota-remaining-tokens": "12000",
        "x-ai-quota-scope": "user",
        "x-ai-quota-reset": "2026-12-27T13:00:00.000Z",
        "retry-after": "300",
      },
    });
    assert.equal(headerUsage.feature, "ai_shortlisting");
    assert.equal(headerUsage.exceeded, true);
    assert.equal(headerUsage.limits.requests.remaining, 0);
    assert.equal(headerUsage.limits.tokens.used, 28000);
    assert.equal(headerUsage.retryAfterSeconds, 300);
  });

  test("formats retry waits, token counts, and quota 429 errors cleanly", () => {
    assert.equal(formatRetryWait(45), "45s");
    assert.equal(formatRetryWait(125), "3m");
    assert.equal(formatRetryWait(3900), "1h 5m");
    assert.equal(formatTokenCount(20000), "20k");
    assert.equal(formatTokenCount(1550), "1.6k");
    assert.equal(formatTokenCount(420), "420");

    const now = Date.UTC(2026, 11, 27, 12, 0, 0);
    assert.equal(getSecondsUntilReset({ resetAt: "2026-12-27T12:02:30.000Z" }, now), 150);

    const msg = formatAiQuotaError({
      response: {
        status: 429,
        data: {
          code: "AI_QUOTA_EXCEEDED",
          message: "AI usage limit reached for ai shortlisting (user limit: 10/10 requests per 1 hour). Retry in 12m.",
          aiUsage: { exceeded: true, retryAfterSeconds: 720 },
        },
      },
    });
    assert.match(msg, /Retry in 12m/);
  });
});
