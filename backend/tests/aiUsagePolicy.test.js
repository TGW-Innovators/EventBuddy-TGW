process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "ai-usage-policy-test-secret-minimum-32-chars";

const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const TeamRequest = require("../models/TeamRequest");
const Submission = require("../models/Submission");
const openRouterClient = require("../utils/openRouterClient");
const aiService = require("../utils/aiService");
const { errorHandler } = require("../utils/errorHandler");
const {
  AI_FEATURES,
  AI_QUOTA_ERROR_CODE,
  AI_PROVIDER_RATE_LIMIT_CODE,
  MemoryAiUsageStore,
  getPolicyConfig,
  getWindowBounds,
  executeWithAiQuota,
  getAiUsageStatus,
  reserveAiQuota,
  setAiUsageStore,
  resetAiUsageStore,
  AiUsageError,
} = require("../utils/aiUsagePolicy");

const eventsRouter = require("../routes/events");
const formsRouter = require("../routes/forms");
const matchingRouter = require("../routes/matching");
const submissionsRouter = require("../routes/submissions");
const aiUsageRouter = require("../routes/aiUsage");
const adminRouter = require("../routes/admin");

function makeQuery(result) {
  const query = {
    select: () => query,
    populate: () => query,
    sort: () => query,
    lean: () => Promise.resolve(result),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return query;
}

function startTestApp(setup) {
  const app = express();
  app.use(express.json());
  setup(app);
  app.use(errorHandler);
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function signToken(id) {
  return jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });
}

describe("Shared AI usage policy core", () => {
  test("shared defaults match documented structure and env overrides work safely", () => {
    const defaults = getPolicyConfig({});
    assert.equal(defaults.windowMs, 3600000);
    assert.equal(defaults.adminBypass, false);
    assert.equal(defaults.endpoints.idea_generation.scopes.user.maxRequests, 15);
    assert.equal(defaults.endpoints.idea_generation.scopes.anonymousIp.maxRequests, 10);
    assert.equal(defaults.endpoints.form_generation.scopes.user.maxRequests, 10);
    assert.equal(defaults.endpoints.form_generation.scopes.event.maxRequests, 25);
    assert.equal(defaults.endpoints.teammate_suggestions.scopes.user.maxRequests, 10);
    assert.equal(defaults.endpoints.teammate_suggestions.scopes.event.maxRequests, 60);
    assert.equal(defaults.endpoints.ai_shortlisting.scopes.user.maxRequests, 10);
    assert.equal(defaults.endpoints.ai_shortlisting.scopes.event.maxRequests, 20);

    const overridden = getPolicyConfig({
      AI_USAGE_WINDOW_MS: "invalid",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "3",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "5000",
      AI_USAGE_ADMIN_BYPASS: "true",
    });
    assert.equal(overridden.windowMs, 3600000);
    assert.equal(overridden.endpoints.form_generation.scopes.user.maxRequests, 3);
    assert.equal(overridden.endpoints.form_generation.scopes.event.maxTokens, 5000);
    assert.equal(overridden.adminBypass, true);
  });

  test("enforces request exhaustion and resets cleanly on the next window boundary", async () => {
    const store = new MemoryAiUsageStore();
    const env = {
      AI_USAGE_WINDOW_MS: "60000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "2",
      AI_USAGE_FORM_USER_MAX_TOKENS: "10000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "10",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "50000",
    };
    const t0 = Date.UTC(2026, 11, 27, 12, 0, 10);

    for (let i = 0; i < 2; i += 1) {
      const { aiUsage } = await executeWithAiQuota(
        {
          feature: AI_FEATURES.FORM_GENERATION,
          user: { _id: "u1", role: "organizer" },
          eventId: "e1",
          estimatedInputTokens: 100,
          estimatedOutputTokens: 200,
          nowMs: t0,
          env,
          store,
        },
        async (ctx) => {
          ctx.recordUsage({ usage: { total_tokens: 150 } });
          return { ok: true };
        }
      );
      assert.equal(aiUsage.consumed.tokens, 150);
      assert.equal(aiUsage.limits.requests.remaining, 1 - i);
    }

    await assert.rejects(
      () =>
        executeWithAiQuota(
          {
            feature: AI_FEATURES.FORM_GENERATION,
            user: { _id: "u1", role: "organizer" },
            eventId: "e1",
            estimatedInputTokens: 100,
            estimatedOutputTokens: 200,
            nowMs: t0,
            env,
            store,
          },
          async () => assert.fail("Provider should not be called when quota is exhausted")
        ),
      (err) => {
        assert.ok(err instanceof AiUsageError);
        assert.equal(err.statusCode, 429);
        assert.equal(err.code, AI_QUOTA_ERROR_CODE);
        assert.equal(err.aiUsage.exceeded, true);
        assert.equal(err.aiUsage.exceededScope, "user");
        assert.equal(err.aiUsage.exceededMetric, "requests");
        assert.equal(err.retryAfterSeconds, 50);
        return true;
      }
    );

    // Next aligned window resets quota to full capacity.
    const nextWindow = t0 + 60000;
    const afterReset = await executeWithAiQuota(
      {
        feature: AI_FEATURES.FORM_GENERATION,
        user: { _id: "u1", role: "organizer" },
        eventId: "e1",
        estimatedInputTokens: 100,
        estimatedOutputTokens: 200,
        nowMs: nextWindow,
        env,
        store,
      },
      async (ctx) => {
        ctx.recordUsage({ usage: { total_tokens: 120 } });
        return { ok: true };
      }
    );
    assert.equal(afterReset.aiUsage.exceeded, false);
    assert.equal(afterReset.aiUsage.limits.requests.remaining, 1);
    assert.equal(afterReset.aiUsage.limits.tokens.used, 120);
  });

  test("enforces token budget exhaustion and reconciles actual tokens", async () => {
    const store = new MemoryAiUsageStore();
    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "20",
      AI_USAGE_FORM_USER_MAX_TOKENS: "1000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "50",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "5000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    const first = await executeWithAiQuota(
      {
        feature: AI_FEATURES.FORM_GENERATION,
        user: { _id: "u-tok", role: "organizer" },
        eventId: "e-tok",
        estimatedInputTokens: 400,
        estimatedOutputTokens: 400,
        nowMs,
        env,
        store,
      },
      async (ctx) => {
        ctx.recordUsage({ usage: { prompt_tokens: 300, completion_tokens: 450 } });
        return "ok";
      }
    );
    assert.equal(first.aiUsage.limits.tokens.used, 750);
    assert.equal(first.aiUsage.limits.tokens.remaining, 250);

    await assert.rejects(
      () =>
        reserveAiQuota({
          feature: AI_FEATURES.FORM_GENERATION,
          user: { _id: "u-tok", role: "organizer" },
          eventId: "e-tok",
          estimatedTokens: 300,
          nowMs,
          env,
          store,
        }),
      (err) => {
        assert.equal(err.statusCode, 429);
        assert.equal(err.aiUsage.exceededMetric, "tokens");
        assert.equal(err.aiUsage.exceededScope, "user");
        return true;
      }
    );
  });

  test("rolls back user bucket reservation when event bucket rejects", async () => {
    const store = new MemoryAiUsageStore();
    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "10",
      AI_USAGE_FORM_USER_MAX_TOKENS: "10000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "1",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "10000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    // Organizer A exhausts the shared event quota.
    await executeWithAiQuota(
      {
        feature: AI_FEATURES.FORM_GENERATION,
        user: { _id: "org-a", role: "organizer" },
        eventId: "shared-event",
        estimatedInputTokens: 100,
        estimatedOutputTokens: 100,
        nowMs,
        env,
        store,
      },
      async (ctx) => {
        ctx.recordUsage({ usage: { total_tokens: 180 } });
      }
    );

    // Organizer B should be rejected on the event scope without losing user quota.
    await assert.rejects(
      () =>
        executeWithAiQuota(
          {
            feature: AI_FEATURES.FORM_GENERATION,
            user: { _id: "org-b", role: "organizer" },
            eventId: "shared-event",
            estimatedInputTokens: 100,
            estimatedOutputTokens: 100,
            nowMs,
            env,
            store,
          },
          async () => assert.fail("Must not run")
        ),
      (err) => {
        assert.equal(err.aiUsage.exceededScope, "event");
        return true;
      }
    );

    const statusB = await getAiUsageStatus({
      feature: AI_FEATURES.FORM_GENERATION,
      user: { _id: "org-b", role: "organizer" },
      eventId: "other-event",
      nowMs,
      env,
      store,
    });
    assert.equal(statusB.scopes.find((s) => s.scopeType === "user" && s.feature === "form_generation").requests.used, 0);
  });

  test("enforces strict concurrency cap with zero over-admission", async () => {
    const store = new MemoryAiUsageStore();
    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_MATCH_USER_MAX_REQUESTS: "3",
      AI_USAGE_MATCH_USER_MAX_TOKENS: "50000",
      AI_USAGE_MATCH_EVENT_MAX_REQUESTS: "100",
      AI_USAGE_MATCH_EVENT_MAX_TOKENS: "100000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
    let providerCalls = 0;

    const outcomes = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        executeWithAiQuota(
          {
            feature: AI_FEATURES.TEAMMATE_SUGGESTIONS,
            user: { _id: "u-burst", role: "participant" },
            eventId: "e-burst",
            estimatedInputTokens: 100,
            estimatedOutputTokens: 200,
            nowMs,
            env,
            store,
          },
          async (ctx) => {
            providerCalls += 1;
            await new Promise((r) => setTimeout(r, 10));
            ctx.recordUsage({ usage: { total_tokens: 250 } });
            return true;
          }
        )
      )
    );

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    assert.equal(fulfilled.length, 3);
    assert.equal(rejected.length, 7);
    assert.equal(providerCalls, 3);
    for (const r of rejected) {
      assert.equal(r.reason.statusCode, 429);
      assert.equal(r.reason.code, AI_QUOTA_ERROR_CODE);
    }
  });

  test("releases unused reserved tokens on pre-response provider failure while retaining request count", async () => {
    const store = new MemoryAiUsageStore();
    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_IDEA_USER_MAX_REQUESTS: "5",
      AI_USAGE_IDEA_USER_MAX_TOKENS: "5000",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    await assert.rejects(
      () =>
        executeWithAiQuota(
          {
            feature: AI_FEATURES.IDEA_GENERATION,
            user: { _id: "u-fail", role: "organizer" },
            estimatedInputTokens: 100,
            estimatedOutputTokens: 1500,
            nowMs,
            env,
            store,
          },
          async () => {
            throw new Error("network down");
          }
        ),
      /network down/
    );

    const status = await getAiUsageStatus({
      feature: AI_FEATURES.IDEA_GENERATION,
      user: { _id: "u-fail", role: "organizer" },
      nowMs,
      env,
      store,
    });
    assert.equal(status.limits.requests.used, 1);
    assert.equal(status.limits.tokens.used, 0);
  });

  test("supports admin env bypass and per-user/per-event overrides including expiry", async () => {
    const store = new MemoryAiUsageStore();
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
    const baseEnv = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "1",
      AI_USAGE_FORM_USER_MAX_TOKENS: "5000",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "50",
      AI_USAGE_FORM_EVENT_MAX_TOKENS: "50000",
      AI_USAGE_ADMIN_BYPASS: "false",
    };

    // By default, admins DO obey quotas.
    await executeWithAiQuota(
      { feature: AI_FEATURES.FORM_GENERATION, user: { _id: "admin-1", role: "admin" }, eventId: "e1", estimatedTokens: 100, nowMs, env: baseEnv, store },
      async (ctx) => ctx.addTokens(100)
    );
    await assert.rejects(
      () =>
        executeWithAiQuota(
          { feature: AI_FEATURES.FORM_GENERATION, user: { _id: "admin-1", role: "admin" }, eventId: "e1", estimatedTokens: 100, nowMs, env: baseEnv, store },
          async () => {}
        ),
      (err) => err.statusCode === 429
    );

    // Explicit env admin bypass skips limits when enabled.
    const bypassRes = await executeWithAiQuota(
      {
        feature: AI_FEATURES.FORM_GENERATION,
        user: { _id: "admin-1", role: "admin" },
        eventId: "e1",
        estimatedTokens: 100,
        nowMs,
        env: { ...baseEnv, AI_USAGE_ADMIN_BYPASS: "true" },
        store,
      },
      async () => "ok"
    );
    assert.equal(bypassRes.aiUsage.bypassed, true);
    assert.equal(bypassRes.aiUsage.bypassReason, "admin_bypass");

    // Per-user override raises the cap until expiry.
    store.setOverride({
      scopeType: "user",
      scopeId: "admin-1",
      feature: AI_FEATURES.FORM_GENERATION,
      maxRequests: 3,
      maxTokens: 10000,
      reason: "Approved hackathon prep",
      expiresAt: new Date(nowMs + 10000),
    });

    const overrideOk = await executeWithAiQuota(
      { feature: AI_FEATURES.FORM_GENERATION, user: { _id: "admin-1", role: "admin" }, eventId: "e1", estimatedTokens: 100, nowMs: nowMs + 1000, env: baseEnv, store },
      async (ctx) => ctx.addTokens(100)
    );
    assert.equal(overrideOk.aiUsage.scopes.find((s) => s.scopeType === "user" && s.feature === "form_generation").overrideApplied, true);
    assert.equal(overrideOk.aiUsage.limits.requests.limit, 3);

    // After override expiry, default cap (1) applies again.
    await assert.rejects(
      () =>
        executeWithAiQuota(
          { feature: AI_FEATURES.FORM_GENERATION, user: { _id: "admin-1", role: "admin" }, eventId: "e1", estimatedTokens: 100, nowMs: nowMs + 20000, env: baseEnv, store },
          async () => {}
        ),
      (err) => err.statusCode === 429 && err.aiUsage.limits.requests.limit === 1
    );
  });

  test("shares aggregate user quota across distinct synchronous AI endpoints", async () => {
    const store = new MemoryAiUsageStore();
    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_USER_MAX_REQUESTS: "2",
      AI_USAGE_USER_MAX_TOKENS: "50000",
      AI_USAGE_IDEA_USER_MAX_REQUESTS: "10",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "10",
      AI_USAGE_SHORTLIST_USER_MAX_REQUESTS: "10",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
    const user = { _id: "u-agg", role: "organizer" };

    await executeWithAiQuota(
      { feature: AI_FEATURES.IDEA_GENERATION, user, estimatedTokens: 100, nowMs, env, store },
      async (ctx) => ctx.addTokens(100)
    );
    await executeWithAiQuota(
      { feature: AI_FEATURES.FORM_GENERATION, user, eventId: "ev-1", estimatedTokens: 100, nowMs, env, store },
      async (ctx) => ctx.addTokens(100)
    );

    await assert.rejects(
      () =>
        executeWithAiQuota(
          { feature: AI_FEATURES.AI_SHORTLISTING, user, eventId: "ev-1", estimatedTokens: 100, nowMs, env, store },
          async () => assert.fail("Aggregate cap must block third call across features")
        ),
      (err) => {
        assert.equal(err.statusCode, 429);
        assert.equal(err.aiUsage.exceededScope, "user");
        assert.equal(err.aiUsage.exceededFeature, "all");
        return true;
      }
    );
  });

  test("getWindowBounds computes aligned window start and retryAfterSeconds", () => {
    const bounds = getWindowBounds(Date.UTC(2026, 0, 1, 10, 45, 30), 3600000);
    assert.equal(bounds.windowStart.toISOString(), "2026-01-01T10:00:00.000Z");
    assert.equal(bounds.resetAt, "2026-01-01T11:00:00.000Z");
    assert.equal(bounds.retryAfterSeconds, 870);
  });

  test("rolls back earlier reservations when a later reserveBucket throws", async () => {
    const baseStore = new MemoryAiUsageStore();
    const reserveAttempts = [];
    const rollbackAttempts = [];
    const faultyStore = {
      getActiveOverrides: (...args) => baseStore.getActiveOverrides(...args),
      getBuckets: (...args) => baseStore.getBuckets(...args),
      async reserveBucket(params) {
        reserveAttempts.push(params.spec.key);
        if (reserveAttempts.length === 2) {
          throw new Error("Simulated store failure on second scope");
        }
        return baseStore.reserveBucket(params);
      },
      async rollbackBucket(params) {
        rollbackAttempts.push(params.spec.key);
        return baseStore.rollbackBucket(params);
      },
      reconcileBucket: (...args) => baseStore.reconcileBucket(...args),
    };

    const env = {
      AI_USAGE_WINDOW_MS: "3600000",
      AI_USAGE_FORM_USER_MAX_REQUESTS: "5",
      AI_USAGE_FORM_EVENT_MAX_REQUESTS: "5",
      AI_USAGE_USER_MAX_REQUESTS: "10",
      AI_USAGE_EVENT_MAX_REQUESTS: "10",
    };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    await assert.rejects(
      () =>
        executeWithAiQuota(
          {
            feature: AI_FEATURES.FORM_GENERATION,
            user: { _id: "u-throw", role: "organizer" },
            eventId: "e-throw",
            estimatedTokens: 300,
            nowMs,
            env,
            store: faultyStore,
          },
          async () => assert.fail("workFn must not execute when reservation throws")
        ),
      /Simulated store failure on second scope/
    );

    assert.equal(reserveAttempts.length, 2);
    assert.deepEqual(rollbackAttempts, [reserveAttempts[0]]);
    for (const bucket of baseStore.buckets.values()) {
      assert.equal(bucket.requests, 0);
      assert.equal(bucket.tokens, 0);
      assert.equal(bucket.reservedTokens, 0);
    }
  });

  test("attempts every scope during partial rollback failure and retries only failed scopes", async () => {
    const baseStore = new MemoryAiUsageStore();
    const rollbackCalls = [];
    let failSecondScopeRollback = true;
    let secondScopeKey = null;

    const faultyStore = {
      getActiveOverrides: (...args) => baseStore.getActiveOverrides(...args),
      getBuckets: (...args) => baseStore.getBuckets(...args),
      reserveBucket: (...args) => baseStore.reserveBucket(...args),
      async rollbackBucket(params) {
        rollbackCalls.push(params.spec.key);
        if (params.spec.key === secondScopeKey && failSecondScopeRollback) {
          failSecondScopeRollback = false;
          throw new Error("Transient rollback failure");
        }
        return baseStore.rollbackBucket(params);
      },
      reconcileBucket: (...args) => baseStore.reconcileBucket(...args),
    };

    const env = { AI_USAGE_WINDOW_MS: "3600000" };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
    const reservation = await reserveAiQuota({
      feature: AI_FEATURES.FORM_GENERATION,
      user: { _id: "u-rb", role: "organizer" },
      eventId: "e-rb",
      estimatedTokens: 400,
      nowMs,
      env,
      store: faultyStore,
    });
    assert.equal(baseStore.buckets.size, 4);
    const allKeys = [...baseStore.buckets.keys()].map((id) => id.split("::")[0]).sort();
    secondScopeKey = allKeys[1];

    // First rollback attempts all 4 scopes, fails only on scope #2, leaves only scope #2 reserved.
    await assert.rejects(
      () => reservation.rollback(),
      (err) => {
        assert.ok(err instanceof AggregateError);
        assert.equal(err.code, "AI_USAGE_ROLLBACK_FAILED");
        assert.deepEqual(err.failedScopes, [secondScopeKey]);
        return true;
      }
    );
    assert.deepEqual(rollbackCalls, allKeys);
    for (const bucket of baseStore.buckets.values()) {
      if (bucket.key === secondScopeKey) {
        assert.equal(bucket.requests, 1);
        assert.equal(bucket.reservedTokens, 400);
      } else {
        assert.equal(bucket.requests, 0);
        assert.equal(bucket.tokens, 0);
        assert.equal(bucket.reservedTokens, 0);
      }
    }

    // Retry rolls back only the failed scope without double-decrementing already-rolled-back scopes.
    await reservation.rollback();
    assert.deepEqual(rollbackCalls, [...allKeys, secondScopeKey]);
    for (const bucket of baseStore.buckets.values()) {
      assert.equal(bucket.requests, 0);
      assert.equal(bucket.tokens, 0);
      assert.equal(bucket.reservedTokens, 0);
    }

    // Cross-operation conflict guard: cannot reconcile after rollback started.
    await assert.rejects(() => reservation.reconcile(100), /after rollback has started/);
  });

  test("attempts every scope during reserve-exception rollback and reports unrecovered failures after retry", async () => {
    const baseStore = new MemoryAiUsageStore();
    const reserveCalls = [];
    const rollbackCalls = [];

    const faultyStore = {
      getActiveOverrides: (...args) => baseStore.getActiveOverrides(...args),
      getBuckets: (...args) => baseStore.getBuckets(...args),
      async reserveBucket(params) {
        reserveCalls.push(params.spec.key);
        if (reserveCalls.length === 4) {
          throw new Error("DB error on fourth scope");
        }
        return baseStore.reserveBucket(params);
      },
      async rollbackBucket(params) {
        rollbackCalls.push(params.spec.key);
        if (params.spec.key === reserveCalls[0]) {
          throw new Error("Persistent rollback error");
        }
        return baseStore.rollbackBucket(params);
      },
      reconcileBucket: (...args) => baseStore.reconcileBucket(...args),
    };

    const env = { AI_USAGE_WINDOW_MS: "3600000" };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    await assert.rejects(
      () =>
        reserveAiQuota({
          feature: AI_FEATURES.FORM_GENERATION,
          user: { _id: "u-rb-fail", role: "organizer" },
          eventId: "e-rb-fail",
          estimatedTokens: 300,
          nowMs,
          env,
          store: faultyStore,
        }),
      (err) => {
        assert.match(err.message, /DB error on fourth scope/);
        assert.deepEqual(err.failedRollbackScopes, [reserveCalls[0]]);
        return true;
      }
    );

    // Initial pass attempted all 3 reserved scopes, then retried only the failed scope once.
    assert.deepEqual(rollbackCalls, [reserveCalls[0], reserveCalls[1], reserveCalls[2], reserveCalls[0]]);
    for (const bucket of baseStore.buckets.values()) {
      if (bucket.key === reserveCalls[0]) {
        assert.equal(bucket.requests, 1);
      } else {
        assert.equal(bucket.requests, 0);
        assert.equal(bucket.tokens, 0);
        assert.equal(bucket.reservedTokens, 0);
      }
    }
  });

  test("attempts every scope during partial reconciliation failure and retries only failed scopes with locked tokens", async () => {
    const baseStore = new MemoryAiUsageStore();
    const reconcileCalls = [];
    let failOnce = true;
    let failingScopeKey = null;

    const faultyStore = {
      getActiveOverrides: (...args) => baseStore.getActiveOverrides(...args),
      getBuckets: (...args) => baseStore.getBuckets(...args),
      reserveBucket: (...args) => baseStore.reserveBucket(...args),
      rollbackBucket: (...args) => baseStore.rollbackBucket(...args),
      async reconcileBucket(params) {
        reconcileCalls.push({ key: params.spec.key, actualTokens: params.actualTokens });
        if (params.spec.key === failingScopeKey && failOnce) {
          failOnce = false;
          throw new Error("Transient reconcile error");
        }
        return baseStore.reconcileBucket(params);
      },
    };

    const env = { AI_USAGE_WINDOW_MS: "3600000" };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
    const reservation = await reserveAiQuota({
      feature: AI_FEATURES.FORM_GENERATION,
      user: { _id: "u-rec", role: "organizer" },
      eventId: "e-rec",
      estimatedTokens: 500,
      nowMs,
      env,
      store: faultyStore,
    });
    const allKeys = [...baseStore.buckets.keys()].map((id) => id.split("::")[0]).sort();
    failingScopeKey = allKeys[1];

    await assert.rejects(
      () => reservation.reconcile(250),
      (err) => {
        assert.ok(err instanceof AggregateError);
        assert.equal(err.code, "AI_USAGE_RECONCILE_FAILED");
        assert.deepEqual(err.failedScopes, [failingScopeKey]);
        return true;
      }
    );

    // Cross-operation conflict guard: cannot roll back after partial reconciliation.
    await assert.rejects(() => reservation.rollback(), /after reconciliation has started/);

    // Pass a different token value on retry; locked value (250) must be used only for the failed scope.
    const finalUsage = await reservation.reconcile(999);
    assert.equal(finalUsage.consumed.tokens, 250);
    assert.equal(finalUsage.scopes.length, 4);
    assert.deepEqual(
      reconcileCalls.map((c) => [c.key, c.actualTokens]),
      [
        ...allKeys.map((k) => [k, 250]),
        [failingScopeKey, 250],
      ]
    );
    for (const bucket of baseStore.buckets.values()) {
      assert.equal(bucket.requests, 1);
      assert.equal(bucket.tokens, 250);
      assert.equal(bucket.reservedTokens, 0);
      assert.equal(bucket.actualTokens, 250);
    }

    // Subsequent reconcile calls are idempotent.
    const repeated = await reservation.reconcile(123);
    assert.equal(repeated, finalUsage);
    assert.equal(reconcileCalls.length, 5);
  });

  test("executeWithAiQuota retries partial reconciliation without re-running workFn or zeroing tokens", async () => {
    const baseStore = new MemoryAiUsageStore();
    const reconcileCalls = [];
    let failOnce = true;
    let workRuns = 0;

    const faultyStore = {
      getActiveOverrides: (...args) => baseStore.getActiveOverrides(...args),
      getBuckets: (...args) => baseStore.getBuckets(...args),
      reserveBucket: (...args) => baseStore.reserveBucket(...args),
      rollbackBucket: (...args) => baseStore.rollbackBucket(...args),
      async reconcileBucket(params) {
        reconcileCalls.push({ key: params.spec.key, actualTokens: params.actualTokens });
        if (failOnce && reconcileCalls.length === 2) {
          failOnce = false;
          throw new Error("Transient reconcile blip");
        }
        return baseStore.reconcileBucket(params);
      },
    };

    const env = { AI_USAGE_WINDOW_MS: "3600000" };
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    const { result, aiUsage } = await executeWithAiQuota(
      {
        feature: AI_FEATURES.FORM_GENERATION,
        user: { _id: "u-exec-rec", role: "organizer" },
        eventId: "e-exec-rec",
        estimatedTokens: 180,
        nowMs,
        env,
        store: faultyStore,
      },
      async () => {
        workRuns += 1;
        return { ok: true };
      }
    );

    assert.deepEqual(result, { ok: true });
    assert.equal(workRuns, 1);
    assert.equal(aiUsage.consumed.tokens, 180);
    assert.equal(reconcileCalls.length, 5);
    for (const bucket of baseStore.buckets.values()) {
      assert.equal(bucket.requests, 1);
      assert.equal(bucket.tokens, 180);
      assert.equal(bucket.reservedTokens, 0);
      assert.equal(bucket.actualTokens, 180);
    }
  });
});

describe("Synchronous AI endpoints HTTP quota integration", () => {
  const originalCreate = openRouterClient.chat.completions.create;
  const originalShortlist = aiService.generateShortlistFromPrompt;
  const prevEnv = { ...process.env };
  let appHandle;
  let store;

  const eventId = "507f1f77bcf86cd799439011";
  const orgId = "507f1f77bcf86cd799439012";
  const participantId = "507f1f77bcf86cd799439013";
  const peerId = "507f1f77bcf86cd799439014";
  const adminId = "507f1f77bcf86cd799439015";

  const users = {
    [orgId]: { _id: orgId, name: "Org", email: "org@test.local", role: "organizer", isVerified: true },
    [participantId]: { _id: participantId, name: "P1", email: "p1@test.local", role: "participant", isVerified: true },
    [peerId]: { _id: peerId, name: "P2", email: "p2@test.local", role: "participant", isVerified: true },
    [adminId]: { _id: adminId, name: "Admin", email: "admin@test.local", role: "admin", isVerified: true },
  };

  beforeEach(async (t) => {
    store = new MemoryAiUsageStore();
    setAiUsageStore(store);

    process.env.AI_USAGE_WINDOW_MS = "3600000";
    process.env.AI_USAGE_IDEA_ANON_MAX_REQUESTS = "1";
    process.env.AI_USAGE_ANON_MAX_REQUESTS = "1";
    process.env.AI_USAGE_FORM_USER_MAX_REQUESTS = "1";
    process.env.AI_USAGE_FORM_EVENT_MAX_REQUESTS = "5";
    process.env.AI_USAGE_MATCH_USER_MAX_REQUESTS = "1";
    process.env.AI_USAGE_MATCH_EVENT_MAX_REQUESTS = "5";
    process.env.AI_USAGE_SHORTLIST_USER_MAX_REQUESTS = "1";
    process.env.AI_USAGE_SHORTLIST_EVENT_MAX_REQUESTS = "5";
    process.env.AI_USAGE_USER_MAX_REQUESTS = "10";
    process.env.AI_USAGE_EVENT_MAX_REQUESTS = "20";

    t.mock.method(User, "findById", (id) => makeQuery(users[id] || null));
    t.mock.method(User, "exists", async (query) => Boolean(users[query._id]));
    t.mock.method(Event, "findById", (id) =>
      makeQuery(id === eventId ? { _id: eventId, organizer: orgId, title: "Demo Hack" } : null)
    );
    t.mock.method(Event, "exists", async (query) => query._id === eventId);
    t.mock.method(Registration, "findOne", () => makeQuery({ status: "registered" }));
    t.mock.method(Registration, "find", () =>
      makeQuery([{ participant: participantId }, { participant: peerId }])
    );
    t.mock.method(TeamRequest, "findOne", () =>
      makeQuery({ _id: "req-1", participant: participantId, skills: ["React"], lookingFor: ["ML"], status: "seeking" })
    );
    t.mock.method(TeamRequest, "find", () =>
      makeQuery([
        { _id: "req-2", participant: users[peerId], skills: ["ML"], lookingFor: ["React"], experience: "intermediate", bio: "ML dev", preferredTrack: "AI", status: "seeking" },
      ])
    );

    t.mock.method(Submission, "find", (filter) => {
      if (filter?._id) return makeQuery([]);
      return makeQuery([
        {
          _id: "507f1f77bcf86cd799439099",
          event: eventId,
          projectTitle: "Smart Grid",
          projectDescription: "Optimizes grid",
          screeningStatus: "completed",
          aiProcessedAt: new Date(),
          aiScore: 90,
          aiAnalysis: { domain: "Energy", technicalScore: 9, designScore: 8, viabilityScore: 9, overallScore: 9, summary: "Strong" },
        },
      ]);
    });

    appHandle = await startTestApp((app) => {
      app.use("/api/events", eventsRouter);
      app.use("/api/forms", formsRouter);
      app.use("/api/matching", matchingRouter);
      app.use("/api/submissions", submissionsRouter);
      app.use("/api/ai", aiUsageRouter);
      app.use("/api/admin", adminRouter);
      app.get("/api/non-ai-ping", (_req, res) => res.json({ success: true, ok: true }));
    });
  });

  afterEach(async () => {
    openRouterClient.chat.completions.create = originalCreate;
    aiService.generateShortlistFromPrompt = originalShortlist;
    resetAiUsageStore();
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("AI_USAGE_") && !(key in prevEnv)) delete process.env[key];
    }
    Object.assign(process.env, prevEnv);
    if (appHandle) await appHandle.close();
  });

  test("applies shared quota headers, 429 body, and Retry-After across all 4 endpoints while non-AI routes stay unaffected", async () => {
    // 1. Idea generation (anonymous IP scope)
    openRouterClient.chat.completions.create = async () => ({
      choices: [{ message: { content: JSON.stringify({ title: "AI Hack", tagline: "Build", description: "Desc", suggestedCategory: "AI", tracks: [], recommendedPrizes: [], proTips: [] }) } }],
      usage: { total_tokens: 210 },
    });

    const idea1 = await fetch(`${appHandle.baseUrl}/api/events/ai-generate-idea`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: "Climate" }),
    });
    assert.equal(idea1.status, 200);
    assert.equal(idea1.headers.get("x-ai-quota-feature"), AI_FEATURES.IDEA_GENERATION);
    assert.equal(idea1.headers.get("x-ai-quota-remaining-requests"), "0");
    const idea1Body = await idea1.json();
    assert.equal(idea1Body.aiUsage.scopes[0].scopeId, "client");
    assert.equal(idea1Body.aiUsage.consumed.tokens, 210);

    const idea2 = await fetch(`${appHandle.baseUrl}/api/events/ai-generate-idea`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: "Climate" }),
    });
    assert.equal(idea2.status, 429);
    assert.ok(Number(idea2.headers.get("retry-after")) >= 1);
    const idea2Body = await idea2.json();
    assert.equal(idea2Body.code, AI_QUOTA_ERROR_CODE);
    assert.equal(idea2Body.aiUsage.exceeded, true);

    // Non-AI endpoint stays 200 with no AI quota headers.
    const ping = await fetch(`${appHandle.baseUrl}/api/non-ai-ping`);
    assert.equal(ping.status, 200);
    assert.equal(ping.headers.get("x-ai-quota-feature"), null);

    // 2. Form generation
    openRouterClient.chat.completions.create = async () => ({
      choices: [{ message: { content: JSON.stringify({ title: "Reg", description: "", fields: [{ label: "Name", type: "text", required: true, placeholder: "", options: [] }] }) } }],
      usage: { total_tokens: 300 },
    });
    const formHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${signToken(orgId)}` };
    const form1 = await fetch(`${appHandle.baseUrl}/api/forms/event/${eventId}/generate`, {
      method: "POST",
      headers: formHeaders,
      body: JSON.stringify({ formType: "registration", targetAudience: "participants", prompt: "Ask name" }),
    });
    assert.equal(form1.status, 200);
    assert.equal((await form1.json()).aiUsage.consumed.tokens, 300);

    const form2 = await fetch(`${appHandle.baseUrl}/api/forms/event/${eventId}/generate`, {
      method: "POST",
      headers: formHeaders,
      body: JSON.stringify({ formType: "registration", targetAudience: "participants", prompt: "Ask name" }),
    });
    assert.equal(form2.status, 429);
    assert.equal((await form2.json()).code, AI_QUOTA_ERROR_CODE);

    // 3. Teammate suggestions
    openRouterClient.chat.completions.create = async () => ({
      choices: [{ message: { content: JSON.stringify({ rankedMatches: [{ id: "req-2", compatibilityScore: 92, reason: "Great fit" }], overallAdvice: "Reach out" }) } }],
      usage: { total_tokens: 280 },
    });
    const matchHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${signToken(participantId)}` };
    const match1 = await fetch(`${appHandle.baseUrl}/api/matching/event/${eventId}/ai-suggest`, {
      method: "POST",
      headers: matchHeaders,
      body: "{}",
    });
    assert.equal(match1.status, 200);
    assert.equal((await match1.json()).aiUsage.feature, AI_FEATURES.TEAMMATE_SUGGESTIONS);

    const match2 = await fetch(`${appHandle.baseUrl}/api/matching/event/${eventId}/ai-suggest`, {
      method: "POST",
      headers: matchHeaders,
      body: "{}",
    });
    assert.equal(match2.status, 429);
    assert.equal((await match2.json()).code, AI_QUOTA_ERROR_CODE);

    // 4. AI shortlisting (multi-batch token reporting via onProviderResponse)
    openRouterClient.chat.completions.create = async () => ({
      choices: [{ message: { content: JSON.stringify({ shortlistedIds: ["507f1f77bcf86cd799439099"], rationale: "Top energy project" }) } }],
      usage: { total_tokens: 410 },
    });
    const shortlist1 = await fetch(`${appHandle.baseUrl}/api/submissions/event/${eventId}/ai-shortlist`, {
      method: "POST",
      headers: formHeaders,
      body: JSON.stringify({ prompt: "Top energy projects", updateStatus: false }),
    });
    assert.equal(shortlist1.status, 200);
    assert.equal((await shortlist1.json()).aiUsage.consumed.tokens, 410);

    const shortlist2 = await fetch(`${appHandle.baseUrl}/api/submissions/event/${eventId}/ai-shortlist`, {
      method: "POST",
      headers: formHeaders,
      body: JSON.stringify({ prompt: "Top energy projects", updateStatus: false }),
    });
    assert.equal(shortlist2.status, 429);
    assert.equal((await shortlist2.json()).code, AI_QUOTA_ERROR_CODE);

    // Read-only usage endpoint reflects exhausted form_generation quota without charging.
    const statusRes = await fetch(
      `${appHandle.baseUrl}/api/ai/usage?feature=form_generation&eventId=${eventId}`,
      { headers: { Authorization: `Bearer ${signToken(orgId)}` } }
    );
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.aiUsage.limits.requests.remaining, 0);

    // Admin reset restores current window quota cleanly.
    const resetRes = await fetch(`${appHandle.baseUrl}/api/admin/ai-usage/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${signToken(adminId)}` },
      body: JSON.stringify({ scopeType: "user", scopeId: orgId, feature: "form_generation" }),
    });
    assert.equal(resetRes.status, 200);
    assert.equal((await resetRes.json()).deletedCount, 1);

    openRouterClient.chat.completions.create = async () => ({
      choices: [{ message: { content: JSON.stringify({ title: "Reg", description: "", fields: [{ label: "Name", type: "text", required: true, placeholder: "", options: [] }] }) } }],
      usage: { total_tokens: 250 },
    });
    const afterReset = await fetch(`${appHandle.baseUrl}/api/forms/event/${eventId}/generate`, {
      method: "POST",
      headers: formHeaders,
      body: JSON.stringify({ formType: "registration", targetAudience: "participants", prompt: "Ask name" }),
    });
    assert.equal(afterReset.status, 200);
  });

  test("distinguishes upstream provider 429 from EventBuddy AI_QUOTA_EXCEEDED", async () => {
    openRouterClient.chat.completions.create = async () => {
      throw Object.assign(new Error("Upstream throttled"), { status: 429 });
    };

    const res = await fetch(`${appHandle.baseUrl}/api/forms/event/${eventId}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${signToken(orgId)}` },
      body: JSON.stringify({ formType: "registration", targetAudience: "participants", prompt: "Ask name" }),
    });
    assert.equal(res.status, 429);
    const body = await res.json();
    assert.equal(body.code, AI_PROVIDER_RATE_LIMIT_CODE);
  });

  test("does not consume quota for validation errors or zero eligible submissions", async () => {
    const formHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${signToken(orgId)}` };

    // Missing prompt -> 400, 0 consumed
    const badForm = await fetch(`${appHandle.baseUrl}/api/forms/event/${eventId}/generate`, {
      method: "POST",
      headers: formHeaders,
      body: JSON.stringify({ formType: "registration", targetAudience: "participants", prompt: "x" }),
    });
    assert.equal(badForm.status, 400);

    // Zero eligible submissions -> 200, 0 consumed
    Submission.find = () => makeQuery([]);
    const emptyShortlist = await fetch(`${appHandle.baseUrl}/api/submissions/event/${eventId}/ai-shortlist`, {
      method: "POST",
      headers: formHeaders,
      body: JSON.stringify({ prompt: "Any project" }),
    });
    assert.equal(emptyShortlist.status, 200);
    const emptyBody = await emptyShortlist.json();
    assert.equal(emptyBody.matchedCount, 0);
    assert.equal(emptyBody.aiUsage.limits.requests.used, 0);

    // Unauthorized caller cannot read event AI usage
    const unauth = await fetch(`${appHandle.baseUrl}/api/ai/usage?feature=form_generation&eventId=${eventId}`);
    assert.equal(unauth.status, 401);

    const wrongRole = await fetch(
      `${appHandle.baseUrl}/api/ai/usage?feature=ai_shortlisting&eventId=${eventId}`,
      { headers: { Authorization: `Bearer ${signToken(participantId)}` } }
    );
    assert.equal(wrongRole.status, 403);
  });
});
