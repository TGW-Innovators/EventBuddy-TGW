process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const AiUsageBucket = require("../models/AiUsageBucket");
const AiUsageOverride = require("../models/AiUsageOverride");
const {
  AI_FEATURES,
  AI_QUOTA_ERROR_CODE,
  MongoAiUsageStore,
  executeWithAiQuota,
  getAiUsageStatus,
  getWindowBounds,
} = require("../utils/aiUsagePolicy");

const BASE_URI = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/eventbuddy_ai_usage_test";

async function canConnect() {
  try {
    await mongoose.connect(BASE_URI, { serverSelectionTimeoutMS: 2000 });
    return true;
  } catch {
    return false;
  }
}

describe("MongoAiUsageStore integration tests", () => {
  let connected = false;
  const store = new MongoAiUsageStore();
  const userA = new mongoose.Types.ObjectId().toString();
  const userB = new mongoose.Types.ObjectId().toString();
  const eventId = new mongoose.Types.ObjectId().toString();
  const adminId = new mongoose.Types.ObjectId();

  before(async () => {
    connected = await canConnect();
    if (!connected) return;
    await AiUsageBucket.syncIndexes();
    await AiUsageOverride.syncIndexes();
  });

  beforeEach(async () => {
    if (!connected) return;
    await AiUsageBucket.deleteMany({ scopeId: { $in: [userA, userB, eventId] } });
    await AiUsageOverride.deleteMany({ scopeId: { $in: [userA, userB, eventId] } });
  });

  after(async () => {
    if (!connected) return;
    await AiUsageBucket.deleteMany({ scopeId: { $in: [userA, userB, eventId] } });
    await AiUsageOverride.deleteMany({ scopeId: { $in: [userA, userB, eventId] } });
    await mongoose.disconnect();
  });

  test("enforces atomic concurrency cap in MongoDB with zero over-admission", async (t) => {
    if (!connected) {
      t.skip("MongoDB is not reachable for AI usage integration test.");
      return;
    }

    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "3",
      AI_USAGE_FORM_USER_MAX_TOKENS: "50000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "100",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "200000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    const outcomes = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        executeWithAiQuota(
          {
            feature: AI_FEATURES.FORM_GENERATION,
            user: { _id: userA, role: "organizer" },
            eventId,
            estimatedInputTokens: 100,
            estimatedOutputTokens: 200,
            nowMs,
            env,
            store,
          },
          async (ctx) => {
            await new Promise((r) => setTimeout(r, 15));
            ctx.recordUsage({ usage: { total_tokens: 220 } });
            return true;
          }
        )
      )
    );

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    assert.equal(fulfilled.length, 3);
    assert.equal(rejected.length, 7);
    for (const r of rejected) {
      assert.equal(r.reason.statusCode, 429);
      assert.equal(r.reason.code, AI_QUOTA_ERROR_CODE);
    }

    const status = await getAiUsageStatus({
      feature: AI_FEATURES.FORM_GENERATION,
      user: { _id: userA, role: "organizer" },
      eventId,
      nowMs,
      env,
      store,
    });
    assert.equal(status.limits.requests.used, 3);
    assert.equal(status.limits.requests.remaining, 0);
    assert.equal(status.limits.tokens.used, 660);
  });

  test("rolls back user reservation when shared MongoDB event bucket is exhausted", async (t) => {
    if (!connected) {
      t.skip("MongoDB is not reachable for AI usage integration test.");
      return;
    }

    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "10",
      AI_USAGE_FORM_USER_MAX_TOKENS: "50000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "1",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "50000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    await executeWithAiQuota(
      { feature: AI_FEATURES.FORM_GENERATION, user: { _id: userA }, eventId, estimatedTokens: 100, nowMs, env, store },
      async (ctx) => ctx.addTokens(80)
    );

    await assert.rejects(
      () =>
        executeWithAiQuota(
          { feature: AI_FEATURES.FORM_GENERATION, user: { _id: userB }, eventId, estimatedTokens: 100, nowMs, env, store },
          async () => assert.fail("Must not run")
        ),
      (err) => err.statusCode === 429 && err.aiUsage.exceededScope === "event"
    );

    const statusB = await getAiUsageStatus({
      feature: AI_FEATURES.FORM_GENERATION,
      user: { _id: userB },
      eventId: new mongoose.Types.ObjectId().toString(),
      nowMs,
      env,
      store,
    });
    assert.equal(statusB.scopes.find((s) => s.scopeType === "user" && s.feature === "form_generation").requests.used, 0);
    assert.equal(statusB.scopes.find((s) => s.scopeType === "user" && s.feature === "form_generation").tokens.used, 0);
  });

  test("honors MongoDB AiUsageOverride and resets current window buckets", async (t) => {
    if (!connected) {
      t.skip("MongoDB is not reachable for AI usage integration test.");
      return;
    }

    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "1",
      AI_USAGE_FORM_USER_MAX_TOKENS: "50000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "10",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "50000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    const overrideDoc = await AiUsageOverride.findOneAndUpdate(
      {
        scopeType: { $eq: "user" },
        scopeId: { $eq: userA },
        feature: { $eq: AI_FEATURES.FORM_GENERATION },
      },
      {
        $set: {
          scopeType: "user",
          scopeId: userA,
          feature: AI_FEATURES.FORM_GENERATION,
          maxRequests: 2,
          maxTokens: 10000,
          bypass: false,
          reason: "Extra event prep quota",
          expiresAt: null,
          updatedBy: adminId,
        },
        $setOnInsert: { createdBy: adminId },
      },
      { returnDocument: "after", upsert: true, runValidators: true }
    );
    assert.equal(overrideDoc.maxRequests, 2);

    const listedOverrides = await AiUsageOverride.find({
      scopeType: { $eq: "user" },
      scopeId: { $eq: userA },
      feature: { $eq: AI_FEATURES.FORM_GENERATION },
    }).lean();
    assert.equal(listedOverrides.length, 1);

    await executeWithAiQuota(
      { feature: AI_FEATURES.FORM_GENERATION, user: { _id: userA }, eventId, estimatedTokens: 100, nowMs, env, store },
      async (ctx) => ctx.addTokens(90)
    );
    await executeWithAiQuota(
      { feature: AI_FEATURES.FORM_GENERATION, user: { _id: userA }, eventId, estimatedTokens: 100, nowMs, env, store },
      async (ctx) => ctx.addTokens(110)
    );

    const bounds = getWindowBounds(nowMs, 3600000);
    const reset = await store.resetBuckets({
      scopeType: "user",
      scopeId: userA,
      feature: AI_FEATURES.FORM_GENERATION,
      windowStart: bounds.windowStart,
    });
    assert.equal(reset.deletedCount, 1);

    const status = await getAiUsageStatus({
      feature: AI_FEATURES.FORM_GENERATION,
      user: { _id: userA },
      eventId,
      nowMs,
      env,
      store,
    });
    assert.equal(status.scopes.find((s) => s.scopeType === "user" && s.feature === "form_generation").requests.used, 0);
  });

  test("rolls back MongoDB reservation on second-scope error and recovers from partial reconciliation failure", async (t) => {
    if (!connected) {
      t.skip("MongoDB is not reachable for AI usage integration test.");
      return;
    }

    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "5",
      AI_USAGE_FORM_USER_MAX_TOKENS: "50000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "5",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "50000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    // 1. Throw on second scope reservation -> first MongoDB bucket must be rolled back cleanly.
    let reserveCount = 0;
    const reserveFaultStore = {
      getActiveOverrides: (...args) => store.getActiveOverrides(...args),
      getBuckets: (...args) => store.getBuckets(...args),
      async reserveBucket(params) {
        reserveCount += 1;
        if (reserveCount === 2) {
          throw new Error("Simulated MongoDB outage on second scope");
        }
        return store.reserveBucket(params);
      },
      rollbackBucket: (...args) => store.rollbackBucket(...args),
      reconcileBucket: (...args) => store.reconcileBucket(...args),
    };

    await assert.rejects(
      () =>
        executeWithAiQuota(
          {
            feature: AI_FEATURES.FORM_GENERATION,
            user: { _id: userA },
            eventId,
            estimatedTokens: 300,
            nowMs,
            env,
            store: reserveFaultStore,
          },
          async () => assert.fail("Must not invoke workFn after reservation failure")
        ),
      /Simulated MongoDB outage on second scope/
    );

    const afterReserveFailure = await AiUsageBucket.find({
      scopeId: { $in: [userA, eventId] },
    }).lean();
    assert.ok(afterReserveFailure.length >= 1);
    for (const bucket of afterReserveFailure) {
      assert.equal(bucket.requests, 0);
      assert.equal(bucket.tokens, 0);
      assert.equal(bucket.reservedTokens, 0);
      assert.equal(bucket.actualTokens, 0);
    }

    // 2. Fail transiently on second scope reconciliation -> retry heals only failed MongoDB bucket.
    let reconcileCount = 0;
    let failedOnce = false;
    const reconcileFaultStore = {
      getActiveOverrides: (...args) => store.getActiveOverrides(...args),
      getBuckets: (...args) => store.getBuckets(...args),
      reserveBucket: (...args) => store.reserveBucket(...args),
      rollbackBucket: (...args) => store.rollbackBucket(...args),
      async reconcileBucket(params) {
        reconcileCount += 1;
        if (!failedOnce && reconcileCount === 2) {
          failedOnce = true;
          throw new Error("Simulated MongoDB timeout during reconciliation");
        }
        return store.reconcileBucket(params);
      },
    };

    const { aiUsage } = await executeWithAiQuota(
      {
        feature: AI_FEATURES.FORM_GENERATION,
        user: { _id: userA },
        eventId,
        estimatedTokens: 500,
        nowMs,
        env,
        store: reconcileFaultStore,
      },
      async (ctx) => {
        ctx.recordUsage({ usage: { total_tokens: 210 } });
        return { ok: true };
      }
    );

    assert.equal(aiUsage.consumed.tokens, 210);
    assert.equal(reconcileCount, 5); // 4 scopes attempted + 1 failed scope retried

    const afterReconcile = await AiUsageBucket.find({
      scopeId: { $in: [userA, eventId] },
    }).lean();
    assert.equal(afterReconcile.length, 4);
    for (const bucket of afterReconcile) {
      assert.equal(bucket.requests, 1);
      assert.equal(bucket.tokens, 210);
      assert.equal(bucket.reservedTokens, 0);
      assert.equal(bucket.actualTokens, 210);
    }
  });
});
