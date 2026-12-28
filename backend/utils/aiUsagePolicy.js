const crypto = require("crypto");
const mongoose = require("mongoose");
const defaultPolicy = require("../../shared/aiUsagePolicy.json");
const AiUsageBucket = require("../models/AiUsageBucket");
const AiUsageOverride = require("../models/AiUsageOverride");
const { AppError } = require("./errorHandler");

const AI_FEATURES = Object.freeze({
  IDEA_GENERATION: "idea_generation",
  FORM_GENERATION: "form_generation",
  TEAMMATE_SUGGESTIONS: "teammate_suggestions",
  AI_SHORTLISTING: "ai_shortlisting",
});

const VALID_FEATURES = new Set(Object.values(AI_FEATURES));
const RESET_SCOPE_MAP = new Map([
  ["user", "user"],
  ["event", "event"],
]);
const RESET_FEATURE_MAP = new Map(
  Object.values(AI_FEATURES).map((feature) => [feature, feature])
);
const OBJECT_ID_HEX_PATTERN = /^[0-9a-fA-F]{24}$/;
const AI_QUOTA_ERROR_CODE = "AI_QUOTA_EXCEEDED";
const AI_PROVIDER_RATE_LIMIT_CODE = "AI_PROVIDER_RATE_LIMIT";
const BUCKET_TTL_GRACE_MS = 24 * 60 * 60 * 1000;

const EXPOSED_AI_QUOTA_HEADERS = Object.freeze([
  "X-AI-Quota-Feature",
  "X-AI-Quota-Policy",
  "X-AI-Quota-Scope",
  "X-AI-Quota-Limit-Requests",
  "X-AI-Quota-Remaining-Requests",
  "X-AI-Quota-Limit-Tokens",
  "X-AI-Quota-Remaining-Tokens",
  "X-AI-Quota-Window-Ms",
  "X-AI-Quota-Reset",
  "Retry-After",
]);

class AiUsageError extends AppError {
  constructor(message, aiUsage, statusCode = 429) {
    super(message, statusCode);
    this.code = AI_QUOTA_ERROR_CODE;
    this.aiUsage = aiUsage;
    this.retryAfterSeconds = aiUsage?.retryAfterSeconds ?? null;
  }
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function formatWindowLabel(windowMs) {
  if (windowMs === 3600000) return "1 hour";
  if (windowMs === 900000) return "15 minutes";
  if (windowMs % 3600000 === 0) return `${windowMs / 3600000} hours`;
  if (windowMs % 60000 === 0) return `${windowMs / 60000} minutes`;
  if (windowMs % 1000 === 0) return `${windowMs / 1000} seconds`;
  return `${windowMs} ms`;
}

function formatRetryDuration(seconds) {
  const safeSeconds = Math.max(1, Math.ceil(Number(seconds) || 1));
  if (safeSeconds < 60) return `${safeSeconds}s`;
  const minutes = Math.ceil(safeSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(safeSeconds / 3600);
  const remMinutes = Math.ceil((safeSeconds % 3600) / 60);
  return remMinutes > 0 && remMinutes < 60 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function getPolicyConfig(env = process.env) {
  const enabled = String(env.AI_USAGE_POLICY_ENABLED ?? "true").trim().toLowerCase() !== "false";
  const adminBypass = String(env.AI_USAGE_ADMIN_BYPASS ?? "false").trim().toLowerCase() === "true";
  const windowMs = parsePositiveInt(env.AI_USAGE_WINDOW_MS, defaultPolicy.windowMs);

  const userAggregate = {
    maxRequests: parseNonNegativeInt(env.AI_USAGE_USER_MAX_REQUESTS, defaultPolicy.userAggregate.maxRequests),
    maxTokens: parseNonNegativeInt(env.AI_USAGE_USER_MAX_TOKENS, defaultPolicy.userAggregate.maxTokens),
  };
  const eventAggregate = {
    maxRequests: parseNonNegativeInt(env.AI_USAGE_EVENT_MAX_REQUESTS, defaultPolicy.eventAggregate.maxRequests),
    maxTokens: parseNonNegativeInt(env.AI_USAGE_EVENT_MAX_TOKENS, defaultPolicy.eventAggregate.maxTokens),
  };
  const anonymousIpAggregate = {
    maxRequests: parseNonNegativeInt(env.AI_USAGE_ANON_MAX_REQUESTS, defaultPolicy.anonymousIpAggregate.maxRequests),
    maxTokens: parseNonNegativeInt(env.AI_USAGE_ANON_MAX_TOKENS, defaultPolicy.anonymousIpAggregate.maxTokens),
  };

  const ep = defaultPolicy.endpoints;
  const endpoints = {
    [AI_FEATURES.IDEA_GENERATION]: {
      label: ep.idea_generation.label,
      route: ep.idea_generation.route,
      scopes: {
        user: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_IDEA_USER_MAX_REQUESTS, ep.idea_generation.scopes.user.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_IDEA_USER_MAX_TOKENS, ep.idea_generation.scopes.user.maxTokens),
        },
        anonymousIp: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_IDEA_ANON_MAX_REQUESTS, ep.idea_generation.scopes.anonymousIp.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_IDEA_ANON_MAX_TOKENS, ep.idea_generation.scopes.anonymousIp.maxTokens),
        },
      },
    },
    [AI_FEATURES.FORM_GENERATION]: {
      label: ep.form_generation.label,
      route: ep.form_generation.route,
      scopes: {
        user: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_FORM_USER_MAX_REQUESTS, ep.form_generation.scopes.user.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_FORM_USER_MAX_TOKENS, ep.form_generation.scopes.user.maxTokens),
        },
        event: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_FORM_EVENT_MAX_REQUESTS, ep.form_generation.scopes.event.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_FORM_EVENT_MAX_TOKENS, ep.form_generation.scopes.event.maxTokens),
        },
      },
    },
    [AI_FEATURES.TEAMMATE_SUGGESTIONS]: {
      label: ep.teammate_suggestions.label,
      route: ep.teammate_suggestions.route,
      scopes: {
        user: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_MATCH_USER_MAX_REQUESTS, ep.teammate_suggestions.scopes.user.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_MATCH_USER_MAX_TOKENS, ep.teammate_suggestions.scopes.user.maxTokens),
        },
        event: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_MATCH_EVENT_MAX_REQUESTS, ep.teammate_suggestions.scopes.event.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_MATCH_EVENT_MAX_TOKENS, ep.teammate_suggestions.scopes.event.maxTokens),
        },
      },
    },
    [AI_FEATURES.AI_SHORTLISTING]: {
      label: ep.ai_shortlisting.label,
      route: ep.ai_shortlisting.route,
      scopes: {
        user: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_SHORTLIST_USER_MAX_REQUESTS, ep.ai_shortlisting.scopes.user.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_SHORTLIST_USER_MAX_TOKENS, ep.ai_shortlisting.scopes.user.maxTokens),
        },
        event: {
          maxRequests: parseNonNegativeInt(env.AI_USAGE_SHORTLIST_EVENT_MAX_REQUESTS, ep.ai_shortlisting.scopes.event.maxRequests),
          maxTokens: parseNonNegativeInt(env.AI_USAGE_SHORTLIST_EVENT_MAX_TOKENS, ep.ai_shortlisting.scopes.event.maxTokens),
        },
      },
    },
  };

  return {
    policyId: defaultPolicy.policyId,
    enabled,
    adminBypass,
    windowMs,
    windowLabel: formatWindowLabel(windowMs),
    userAggregate,
    eventAggregate,
    anonymousIpAggregate,
    endpoints,
  };
}

function getWindowBounds(nowMs, windowMs) {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const windowStartMs = Math.floor(safeNowMs / windowMs) * windowMs;
  const windowEndMs = windowStartMs + windowMs;
  const retryAfterSeconds = Math.max(1, Math.ceil((windowEndMs - safeNowMs) / 1000));

  return {
    windowStart: new Date(windowStartMs),
    windowEnd: new Date(windowEndMs),
    expiresAt: new Date(windowEndMs + BUCKET_TTL_GRACE_MS),
    resetAt: new Date(windowEndMs).toISOString(),
    retryAfterSeconds,
  };
}

function normalizeIp(req) {
  const raw = req?.ip || req?.socket?.remoteAddress || req?.connection?.remoteAddress || "unknown";
  return String(raw).replace(/^::ffff:/i, "").trim() || "unknown";
}

function hashIpScopeId(ip) {
  return crypto.createHash("sha256").update(String(ip || "unknown")).digest("hex").slice(0, 24);
}

function makeBucketKey(scopeType, scopeId, feature) {
  return `${scopeType}:${scopeId}:feature:${feature}`;
}

function normalizeId(value) {
  if (!value) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value.toString === "function") {
    const str = value.toString().trim();
    return str && str !== "[object Object]" ? str : null;
  }
  return null;
}

function estimateTokensFromMessages(messages = [], maxOutputTokens = 0) {
  const inputChars = messages.reduce((sum, msg) => sum + String(msg?.content || "").length, 0);
  const estimatedInputTokens = Math.max(1, Math.ceil(inputChars / 4));
  const estimatedOutputTokens = Math.max(0, Math.floor(Number(maxOutputTokens) || 0));
  return {
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedTotalTokens: estimatedInputTokens + estimatedOutputTokens,
  };
}

function extractResponseTokens(aiResponse, fallbackInputTokens = 0) {
  const total = aiResponse?.usage?.total_tokens;
  if (Number.isFinite(total) && total >= 0) {
    return Math.ceil(total);
  }
  const promptTok = aiResponse?.usage?.prompt_tokens;
  const compTok = aiResponse?.usage?.completion_tokens;
  if (Number.isFinite(promptTok) && promptTok >= 0 && Number.isFinite(compTok) && compTok >= 0) {
    return Math.ceil(promptTok + compTok);
  }
  const contentChars = String(aiResponse?.choices?.[0]?.message?.content || "").length;
  const estimatedOutput = contentChars > 0 ? Math.ceil(contentChars / 4) : 0;
  return Math.max(0, Math.ceil(Number(fallbackInputTokens) || 0) + estimatedOutput);
}

function resolveOverrideForScope(overrides, scopeType, scopeId, feature) {
  if (!Array.isArray(overrides) || overrides.length === 0) return null;
  const exact = overrides.find(
    (o) => o.scopeType === scopeType && o.scopeId === scopeId && o.feature === feature
  );
  if (exact) return exact;
  const wildcard = overrides.find(
    (o) => o.scopeType === scopeType && o.scopeId === scopeId && o.feature === "all"
  );
  return wildcard || null;
}

function buildScopeSpecs({ feature, user, eventId, ip, policy, overrides = [] }) {
  const endpointConfig = policy.endpoints[feature];
  if (!endpointConfig) {
    throw new AppError(`Unknown AI usage feature '${feature}'.`, 500);
  }

  const userId = normalizeId(user?._id || user?.id);
  const normalizedEventId = normalizeId(eventId);
  const specs = [];

  const pushSpec = (scopeType, scopeId, bucketFeature, defaults) => {
    if (!defaults || !scopeId) return;
    const override = scopeType === "ip"
      ? null
      : resolveOverrideForScope(overrides, scopeType, scopeId, bucketFeature);

    if (override?.bypass === true) {
      return;
    }

    const limitRequests = Number.isInteger(override?.maxRequests)
      ? override.maxRequests
      : defaults.maxRequests;
    const limitTokens = Number.isInteger(override?.maxTokens)
      ? override.maxTokens
      : defaults.maxTokens;

    specs.push({
      key: makeBucketKey(scopeType, scopeId, bucketFeature),
      scopeType,
      scopeId,
      feature: bucketFeature,
      limitRequests,
      limitTokens,
      overrideApplied: Boolean(override),
      overrideId: override?._id ? normalizeId(override._id) : null,
      overrideReason: override?.reason || null,
    });
  };

  if (userId) {
    pushSpec("user", userId, feature, endpointConfig.scopes.user);
    pushSpec("user", userId, "all", policy.userAggregate);
  } else if (endpointConfig.scopes.anonymousIp) {
    const ipScopeId = hashIpScopeId(ip);
    pushSpec("ip", ipScopeId, feature, endpointConfig.scopes.anonymousIp);
    pushSpec("ip", ipScopeId, "all", policy.anonymousIpAggregate);
  }

  if (normalizedEventId && endpointConfig.scopes.event) {
    pushSpec("event", normalizedEventId, feature, endpointConfig.scopes.event);
    pushSpec("event", normalizedEventId, "all", policy.eventAggregate);
  }

  // Deterministic ordering prevents reservation/rollback order drift.
  specs.sort((a, b) => a.key.localeCompare(b.key));
  return specs;
}

class MongoAiUsageStore {
  async getActiveOverrides(targets, now) {
    if (!Array.isArray(targets) || targets.length === 0) return [];
    const orClauses = targets.map(({ scopeType, scopeId }) => ({ scopeType, scopeId }));
    return AiUsageOverride.find({
      $or: orClauses,
      $and: [
        {
          $or: [
            { expiresAt: null },
            { expiresAt: { $gt: now } },
          ],
        },
      ],
    }).lean();
  }

  async getBuckets(keys, windowStart) {
    if (!Array.isArray(keys) || keys.length === 0) return new Map();
    const docs = await AiUsageBucket.find({
      key: { $in: keys },
      windowStart,
    }).lean();
    return new Map(docs.map((doc) => [doc.key, doc]));
  }

  async reserveBucket({
    spec,
    windowStart,
    windowEnd,
    expiresAt,
    requestCost,
    tokenCost,
    now,
  }) {
    const maxAllowedRequests = spec.limitRequests - requestCost;
    const maxAllowedTokens = spec.limitTokens - tokenCost;
    if (maxAllowedRequests < 0 || maxAllowedTokens < 0) {
      const existing = await AiUsageBucket.findOne({ key: spec.key, windowStart }).lean();
      return {
        reserved: false,
        exceedsLimit: true,
        exceededMetric: maxAllowedRequests < 0 ? "requests" : "tokens",
        bucket: existing || { requests: 0, tokens: 0 },
      };
    }

    const filter = {
      key: spec.key,
      windowStart,
      requests: { $lte: maxAllowedRequests },
      tokens: { $lte: maxAllowedTokens },
    };
    const update = {
      $inc: { requests: requestCost, tokens: tokenCost, reservedTokens: tokenCost },
      $set: { lastUsedAt: now },
    };

    let updated = await AiUsageBucket.findOneAndUpdate(filter, update, { returnDocument: "after" }).lean();
    if (!updated) {
      try {
        await AiUsageBucket.updateOne(
          { key: spec.key, windowStart },
          {
            $setOnInsert: {
              key: spec.key,
              scopeType: spec.scopeType,
              scopeId: spec.scopeId,
              feature: spec.feature,
              windowStart,
              windowEnd,
              expiresAt,
              requests: 0,
              tokens: 0,
              reservedTokens: 0,
              actualTokens: 0,
              lastUsedAt: now,
            },
          },
          { upsert: true }
        );
      } catch (err) {
        if (err?.code !== 11000) throw err;
      }

      updated = await AiUsageBucket.findOneAndUpdate(filter, update, { returnDocument: "after" }).lean();
    }

    if (updated) {
      return { reserved: true, bucket: updated };
    }

    const current = await AiUsageBucket.findOne({ key: spec.key, windowStart }).lean();
    const requests = current?.requests ?? 0;
    const tokens = current?.tokens ?? 0;
    const exceededMetric = requests + requestCost > spec.limitRequests ? "requests" : "tokens";
    return {
      reserved: false,
      exceededMetric,
      bucket: { requests, tokens },
    };
  }

  async rollbackBucket({ spec, windowStart, requestCost, tokenCost }) {
    await AiUsageBucket.updateOne(
      { key: spec.key, windowStart },
      [
        {
          $set: {
            requests: { $max: [0, { $subtract: ["$requests", requestCost] }] },
            tokens: { $max: [0, { $subtract: ["$tokens", tokenCost] }] },
            reservedTokens: { $max: [0, { $subtract: ["$reservedTokens", tokenCost] }] },
          },
        },
      ],
      { updatePipeline: true }
    );
  }

  async reconcileBucket({ spec, windowStart, reservedTokens, actualTokens }) {
    const tokenDelta = actualTokens - reservedTokens;
    const updated = await AiUsageBucket.findOneAndUpdate(
      { key: spec.key, windowStart },
      [
        {
          $set: {
            tokens: { $max: [0, { $add: ["$tokens", tokenDelta] }] },
            reservedTokens: { $max: [0, { $subtract: ["$reservedTokens", reservedTokens] }] },
            actualTokens: { $add: ["$actualTokens", actualTokens] },
          },
        },
      ],
      { returnDocument: "after", updatePipeline: true }
    ).lean();
    return updated;
  }

  async resetBuckets({ scopeType, scopeId, feature, windowStart }) {
    const safeScopeType = typeof scopeType === "string" ? RESET_SCOPE_MAP.get(scopeType) : null;
    if (!safeScopeType || typeof scopeId !== "string" || !OBJECT_ID_HEX_PATTERN.test(scopeId.trim())) {
      throw new AppError("Invalid AI usage reset target.", 400);
    }
    const safeScopeId = new mongoose.Types.ObjectId(scopeId.trim()).toHexString();
    const safeWindowStart = new Date(windowStart);
    const query = {
      scopeType: { $eq: safeScopeType },
      scopeId: { $eq: safeScopeId },
      windowStart: { $eq: safeWindowStart },
    };
    const safeFeature = typeof feature === "string" ? RESET_FEATURE_MAP.get(feature) : null;
    if (safeFeature) {
      query.feature = { $eq: safeFeature };
    }
    const result = await AiUsageBucket.deleteMany(query);
    return { deletedCount: result?.deletedCount ?? 0 };
  }
}

class MemoryAiUsageStore {
  constructor() {
    this.buckets = new Map();
    this.overrides = new Map();
  }

  _bucketId(key, windowStart) {
    return `${key}::${windowStart.getTime()}`;
  }

  _overrideId(scopeType, scopeId, feature) {
    return `${scopeType}::${scopeId}::${feature}`;
  }

  setOverride(override) {
    const id = this._overrideId(override.scopeType, override.scopeId, override.feature || "all");
    this.overrides.set(id, {
      _id: override._id || id,
      scopeType: override.scopeType,
      scopeId: override.scopeId,
      feature: override.feature || "all",
      maxRequests: override.maxRequests ?? null,
      maxTokens: override.maxTokens ?? null,
      bypass: Boolean(override.bypass),
      reason: override.reason || "Test override",
      expiresAt: override.expiresAt ? new Date(override.expiresAt) : null,
      createdBy: override.createdBy || null,
      updatedBy: override.updatedBy || null,
    });
    return this.overrides.get(id);
  }

  deleteOverride(scopeType, scopeId, feature = "all") {
    return this.overrides.delete(this._overrideId(scopeType, scopeId, feature));
  }

  async getActiveOverrides(targets, now) {
    const targetSet = new Set(targets.map((t) => `${t.scopeType}::${t.scopeId}`));
    const result = [];
    for (const override of this.overrides.values()) {
      if (!targetSet.has(`${override.scopeType}::${override.scopeId}`)) continue;
      if (override.expiresAt && new Date(override.expiresAt) <= now) continue;
      result.push({ ...override });
    }
    return result;
  }

  async getBuckets(keys, windowStart) {
    const map = new Map();
    for (const key of keys) {
      const entry = this.buckets.get(this._bucketId(key, windowStart));
      if (entry) map.set(key, { ...entry });
    }
    return map;
  }

  async reserveBucket({
    spec,
    windowStart,
    windowEnd,
    expiresAt,
    requestCost,
    tokenCost,
    now,
  }) {
    const id = this._bucketId(spec.key, windowStart);
    let bucket = this.buckets.get(id);
    if (!bucket) {
      bucket = {
        key: spec.key,
        scopeType: spec.scopeType,
        scopeId: spec.scopeId,
        feature: spec.feature,
        windowStart,
        windowEnd,
        expiresAt,
        requests: 0,
        tokens: 0,
        reservedTokens: 0,
        actualTokens: 0,
        lastUsedAt: now,
      };
      this.buckets.set(id, bucket);
    }

    if (requestCost > spec.limitRequests || tokenCost > spec.limitTokens) {
      return {
        reserved: false,
        exceedsLimit: true,
        exceededMetric: requestCost > spec.limitRequests ? "requests" : "tokens",
        bucket: { requests: bucket.requests, tokens: bucket.tokens },
      };
    }

    if (bucket.requests + requestCost > spec.limitRequests) {
      return {
        reserved: false,
        exceededMetric: "requests",
        bucket: { requests: bucket.requests, tokens: bucket.tokens },
      };
    }

    if (bucket.tokens + tokenCost > spec.limitTokens) {
      return {
        reserved: false,
        exceededMetric: "tokens",
        bucket: { requests: bucket.requests, tokens: bucket.tokens },
      };
    }

    bucket.requests += requestCost;
    bucket.tokens += tokenCost;
    bucket.reservedTokens += tokenCost;
    bucket.lastUsedAt = now;
    return { reserved: true, bucket: { ...bucket } };
  }

  async rollbackBucket({ spec, windowStart, requestCost, tokenCost }) {
    const id = this._bucketId(spec.key, windowStart);
    const bucket = this.buckets.get(id);
    if (!bucket) return;
    bucket.requests = Math.max(0, bucket.requests - requestCost);
    bucket.tokens = Math.max(0, bucket.tokens - tokenCost);
    bucket.reservedTokens = Math.max(0, bucket.reservedTokens - tokenCost);
  }

  async reconcileBucket({ spec, windowStart, reservedTokens, actualTokens }) {
    const id = this._bucketId(spec.key, windowStart);
    const bucket = this.buckets.get(id);
    if (!bucket) return null;
    const tokenDelta = actualTokens - reservedTokens;
    bucket.tokens = Math.max(0, bucket.tokens + tokenDelta);
    bucket.reservedTokens = Math.max(0, bucket.reservedTokens - reservedTokens);
    bucket.actualTokens += actualTokens;
    return { ...bucket };
  }

  async resetBuckets({ scopeType, scopeId, feature, windowStart }) {
    let deletedCount = 0;
    for (const [id, bucket] of this.buckets.entries()) {
      if (
        bucket.scopeType === scopeType &&
        bucket.scopeId === scopeId &&
        bucket.windowStart.getTime() === windowStart.getTime() &&
        (!feature || feature === "all" || bucket.feature === feature)
      ) {
        this.buckets.delete(id);
        deletedCount += 1;
      }
    }
    return { deletedCount };
  }
}

const mongoStore = new MongoAiUsageStore();
let testFallbackMemoryStore = null;
let configuredStore = null;

function getStore() {
  if (configuredStore) return configuredStore;
  if (process.env.NODE_ENV === "test" && mongoose.connection.readyState !== 1) {
    if (!testFallbackMemoryStore) {
      testFallbackMemoryStore = new MemoryAiUsageStore();
    }
    return testFallbackMemoryStore;
  }
  return mongoStore;
}

function setAiUsageStore(store) {
  configuredStore = store;
}

function resetAiUsageStore() {
  configuredStore = null;
  testFallbackMemoryStore = null;
}

function serializeScopeSnapshot(spec, bucket) {
  const usedRequests = Math.max(0, bucket?.requests ?? 0);
  const usedTokens = Math.max(0, bucket?.tokens ?? 0);
  return {
    scopeType: spec.scopeType,
    // Do not leak raw or hashed client IP identifiers back to callers.
    scopeId: spec.scopeType === "ip" ? "client" : spec.scopeId,
    feature: spec.feature,
    overrideApplied: spec.overrideApplied,
    requests: {
      limit: spec.limitRequests,
      used: usedRequests,
      remaining: Math.max(0, spec.limitRequests - usedRequests),
    },
    tokens: {
      limit: spec.limitTokens,
      used: usedTokens,
      remaining: Math.max(0, spec.limitTokens - usedTokens),
    },
  };
}

function pickBindingLimits(scopes, exceededScope = null, exceededMetric = null) {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    return {
      bindingScope: null,
      requests: null,
      tokens: null,
    };
  }

  const byTightestRequests = [...scopes].sort(
    (a, b) => a.requests.remaining - b.requests.remaining || a.requests.limit - b.requests.limit
  )[0];
  const byTightestTokens = [...scopes].sort(
    (a, b) => a.tokens.remaining - b.tokens.remaining || a.tokens.limit - b.tokens.limit
  )[0];

  const exceededSnapshot = exceededScope
    ? scopes.find(
      (s) => s.scopeType === exceededScope.scopeType && s.feature === exceededScope.feature
    )
    : null;

  const requests = exceededSnapshot && exceededMetric === "requests"
    ? exceededSnapshot.requests
    : byTightestRequests.requests;
  const tokens = exceededSnapshot && exceededMetric === "tokens"
    ? exceededSnapshot.tokens
    : byTightestTokens.tokens;

  const bindingScope = exceededSnapshot?.scopeType
    || (exceededMetric === "tokens" ? byTightestTokens.scopeType : byTightestRequests.scopeType);

  return { bindingScope, requests, tokens };
}

function buildUsageMetadata({
  feature,
  policy,
  bounds,
  scopes,
  bypassed = false,
  bypassReason = null,
  exceeded = false,
  exceededScope = null,
  exceededMetric = null,
  consumed = null,
}) {
  const { bindingScope, requests, tokens } = pickBindingLimits(
    scopes,
    exceededScope,
    exceededMetric
  );

  return {
    feature,
    featureLabel: policy.endpoints[feature]?.label || feature,
    policy: policy.policyId,
    windowMs: policy.windowMs,
    windowLabel: policy.windowLabel,
    windowStart: bounds.windowStart.toISOString(),
    resetAt: bounds.resetAt,
    retryAfterSeconds: bounds.retryAfterSeconds,
    bypassed,
    bypassReason,
    exceeded,
    exceededScope: exceededScope?.scopeType || null,
    exceededFeature: exceededScope?.feature || null,
    exceededMetric,
    bindingScope,
    consumed,
    limits: {
      requests,
      tokens,
    },
    scopes,
  };
}

function setResponseHeader(res, name, value) {
  if (!res || value === undefined || value === null) return;
  const text = String(value);
  if (typeof res.set === "function") {
    res.set(name, text);
  } else if (typeof res.setHeader === "function") {
    res.setHeader(name, text);
  }
}

function applyAiUsageHeaders(res, aiUsage) {
  if (!res || !aiUsage) return;
  setResponseHeader(res, "X-AI-Quota-Feature", aiUsage.feature);
  setResponseHeader(res, "X-AI-Quota-Policy", aiUsage.policy);
  setResponseHeader(res, "X-AI-Quota-Window-Ms", aiUsage.windowMs);
  setResponseHeader(res, "X-AI-Quota-Reset", aiUsage.resetAt);

  if (aiUsage.bindingScope) {
    setResponseHeader(res, "X-AI-Quota-Scope", aiUsage.bindingScope);
  }
  if (aiUsage.limits?.requests) {
    setResponseHeader(res, "X-AI-Quota-Limit-Requests", aiUsage.limits.requests.limit);
    setResponseHeader(res, "X-AI-Quota-Remaining-Requests", aiUsage.limits.requests.remaining);
  }
  if (aiUsage.limits?.tokens) {
    setResponseHeader(res, "X-AI-Quota-Limit-Tokens", aiUsage.limits.tokens.limit);
    setResponseHeader(res, "X-AI-Quota-Remaining-Tokens", aiUsage.limits.tokens.remaining);
  }
  if (aiUsage.exceeded) {
    setResponseHeader(res, "Retry-After", aiUsage.retryAfterSeconds);
  }
}

function buildQuotaExceededMessage({ featureLabel, scopeType, metric, used, limit, cost, exceedsLimit, retryAfterSeconds, windowLabel }) {
  const retryText = formatRetryDuration(retryAfterSeconds);
  if (exceedsLimit) {
    return `This ${featureLabel.toLowerCase()} request exceeds the configured ${scopeType} ${metric} budget (${cost}/${limit} ${metric} per ${windowLabel}). Reduce the request size and try again.`;
  }
  return `AI ${metric === "tokens" ? "token budget" : "usage limit"} reached for ${featureLabel.toLowerCase()} (${scopeType} limit: ${used}/${limit} ${metric} per ${windowLabel}). Retry in ${retryText}.`;
}

async function resolveScopesAndOverrides({ feature, user, eventId, ip, policy, store, now }) {
  const targets = [];
  const userId = normalizeId(user?._id || user?.id);
  const normalizedEventId = normalizeId(eventId);
  if (userId) targets.push({ scopeType: "user", scopeId: userId });
  if (normalizedEventId) targets.push({ scopeType: "event", scopeId: normalizedEventId });

  const overrides = await store.getActiveOverrides(targets, now);
  return buildScopeSpecs({ feature, user, eventId: normalizedEventId, ip, policy, overrides });
}

async function getAiUsageStatus({
  feature,
  user = null,
  eventId = null,
  ip = "unknown",
  nowMs = Date.now(),
  env = process.env,
  store = getStore(),
}) {
  if (!VALID_FEATURES.has(feature)) {
    throw new AppError(`Invalid AI feature '${feature}'.`, 400);
  }

  const policy = getPolicyConfig(env);
  const now = new Date(nowMs);
  const bounds = getWindowBounds(nowMs, policy.windowMs);

  if (!policy.enabled) {
    return buildUsageMetadata({
      feature,
      policy,
      bounds,
      scopes: [],
      bypassed: true,
      bypassReason: "policy_disabled",
    });
  }

  if (policy.adminBypass && user?.role === "admin") {
    return buildUsageMetadata({
      feature,
      policy,
      bounds,
      scopes: [],
      bypassed: true,
      bypassReason: "admin_bypass",
    });
  }

  const specs = await resolveScopesAndOverrides({ feature, user, eventId, ip, policy, store, now });
  const bucketMap = await store.getBuckets(specs.map((s) => s.key), bounds.windowStart);
  const scopes = specs.map((spec) => serializeScopeSnapshot(spec, bucketMap.get(spec.key)));

  return buildUsageMetadata({
    feature,
    policy,
    bounds,
    scopes,
    bypassed: specs.length === 0,
    bypassReason: specs.length === 0 ? "override_bypass" : null,
  });
}

function createPartialSettlementError(operation, failures) {
  const scopeKeys = failures.map((f) => f.spec.key);
  const err = new AggregateError(
    failures.map((f) => f.error),
    `AI usage ${operation} failed for ${failures.length} scope(s): ${scopeKeys.join(", ")}.`
  );
  err.code = operation === "rollback" ? "AI_USAGE_ROLLBACK_FAILED" : "AI_USAGE_RECONCILE_FAILED";
  err.failedScopes = scopeKeys;
  err.failures = failures;
  return err;
}

async function rollbackReservedScopes({
  store,
  reservedSpecs,
  scopeStates,
  windowStart,
  requestCost,
  tokenCost,
}) {
  const failures = [];

  // Always attempt every still-reserved scope so a single failure cannot strand the rest.
  for (const spec of reservedSpecs) {
    if (scopeStates.get(spec.key) !== "reserved") continue;

    try {
      await store.rollbackBucket({
        spec,
        windowStart,
        requestCost,
        tokenCost,
      });
      scopeStates.set(spec.key, "rolled_back");
    } catch (error) {
      failures.push({ spec, error });
      console.error(
        "[AI Usage Policy] Failed to roll back reservation for scope %s: %s",
        spec.key,
        error?.message || error
      );
    }
  }

  return failures;
}

async function rollbackWithSingleRetry(params) {
  const firstFailures = await rollbackReservedScopes(params);
  if (firstFailures.length === 0) return [];
  // Retry only the scopes that failed on the first rollback attempt.
  return rollbackReservedScopes(params);
}

async function reserveAiQuota({
  feature,
  user = null,
  eventId = null,
  ip = "unknown",
  requestCost = 1,
  estimatedTokens = 0,
  nowMs = Date.now(),
  env = process.env,
  store = getStore(),
  res = null,
}) {
  if (!VALID_FEATURES.has(feature)) {
    throw new AppError(`Invalid AI feature '${feature}'.`, 400);
  }

  const safeRequestCost = Math.max(0, Math.floor(Number(requestCost) || 0));
  const safeTokenCost = Math.max(0, Math.ceil(Number(estimatedTokens) || 0));
  const policy = getPolicyConfig(env);
  const now = new Date(nowMs);
  const bounds = getWindowBounds(nowMs, policy.windowMs);

  if (!policy.enabled) {
    const aiUsage = buildUsageMetadata({
      feature,
      policy,
      bounds,
      scopes: [],
      bypassed: true,
      bypassReason: "policy_disabled",
    });
    applyAiUsageHeaders(res, aiUsage);
    return {
      aiUsage,
      reconcile: async () => aiUsage,
      rollback: async () => {},
    };
  }

  if (policy.adminBypass && user?.role === "admin") {
    const aiUsage = buildUsageMetadata({
      feature,
      policy,
      bounds,
      scopes: [],
      bypassed: true,
      bypassReason: "admin_bypass",
    });
    applyAiUsageHeaders(res, aiUsage);
    return {
      aiUsage,
      reconcile: async () => aiUsage,
      rollback: async () => {},
    };
  }

  const specs = await resolveScopesAndOverrides({ feature, user, eventId, ip, policy, store, now });
  if (specs.length === 0) {
    const aiUsage = buildUsageMetadata({
      feature,
      policy,
      bounds,
      scopes: [],
      bypassed: true,
      bypassReason: "override_bypass",
    });
    applyAiUsageHeaders(res, aiUsage);
    return {
      aiUsage,
      reconcile: async () => aiUsage,
      rollback: async () => {},
    };
  }

  const reservedSpecs = [];
  const reservedBuckets = new Map();
  const scopeStates = new Map();

  for (const spec of specs) {
    let outcome;
    try {
      outcome = await store.reserveBucket({
        spec,
        windowStart: bounds.windowStart,
        windowEnd: bounds.windowEnd,
        expiresAt: bounds.expiresAt,
        requestCost: safeRequestCost,
        tokenCost: safeTokenCost,
        now,
      });
    } catch (reserveErr) {
      // Compensate every scope already confirmed reserved before propagating the store error.
      const rollbackFailures = await rollbackWithSingleRetry({
        store,
        reservedSpecs,
        scopeStates,
        windowStart: bounds.windowStart,
        requestCost: safeRequestCost,
        tokenCost: safeTokenCost,
      });
      if (rollbackFailures.length > 0 && reserveErr && typeof reserveErr === "object") {
        reserveErr.rollbackFailures = rollbackFailures;
        reserveErr.failedRollbackScopes = rollbackFailures.map((f) => f.spec.key);
      }
      throw reserveErr;
    }

    if (!outcome.reserved) {
      // Compensate every earlier confirmed reservation before returning 429.
      const rollbackFailures = await rollbackWithSingleRetry({
        store,
        reservedSpecs,
        scopeStates,
        windowStart: bounds.windowStart,
        requestCost: safeRequestCost,
        tokenCost: safeTokenCost,
      });

      let currentBuckets;
      try {
        currentBuckets = await store.getBuckets(specs.map((s) => s.key), bounds.windowStart);
      } catch (readErr) {
        console.error(
          "[AI Usage Policy] Failed to refresh buckets after quota denial: %s",
          readErr?.message || readErr
        );
        currentBuckets = reservedBuckets;
      }

      const scopes = specs.map((s) => serializeScopeSnapshot(s, currentBuckets.get(s.key)));
      const aiUsage = buildUsageMetadata({
        feature,
        policy,
        bounds,
        scopes,
        exceeded: true,
        exceededScope: spec,
        exceededMetric: outcome.exceededMetric,
        consumed: { requests: 0, tokens: 0 },
      });

      applyAiUsageHeaders(res, aiUsage);
      const metricUsed = outcome.exceededMetric === "tokens"
        ? (outcome.bucket?.tokens ?? 0)
        : (outcome.bucket?.requests ?? 0);
      const metricLimit = outcome.exceededMetric === "tokens"
        ? spec.limitTokens
        : spec.limitRequests;
      const metricCost = outcome.exceededMetric === "tokens"
        ? safeTokenCost
        : safeRequestCost;

      const message = buildQuotaExceededMessage({
        featureLabel: policy.endpoints[feature].label,
        scopeType: spec.scopeType,
        metric: outcome.exceededMetric,
        used: metricUsed,
        limit: metricLimit,
        cost: metricCost,
        exceedsLimit: Boolean(outcome.exceedsLimit),
        retryAfterSeconds: bounds.retryAfterSeconds,
        windowLabel: policy.windowLabel,
      });

      const quotaErr = new AiUsageError(message, aiUsage, 429);
      if (rollbackFailures.length > 0) {
        quotaErr.rollbackFailures = rollbackFailures;
        quotaErr.failedRollbackScopes = rollbackFailures.map((f) => f.spec.key);
      }
      throw quotaErr;
    }

    reservedSpecs.push(spec);
    reservedBuckets.set(spec.key, outcome.bucket);
    scopeStates.set(spec.key, "reserved");
  }

  // Per-scope settlement state allows safe, idempotent retries after partial failures.
  let settlementMode = null; // null | "rollback" | "reconcile"
  let lockedActualTokens = null;
  let finalUsage = null;
  const reconciledBuckets = new Map();

  const initialScopes = specs.map((spec) => serializeScopeSnapshot(spec, reservedBuckets.get(spec.key)));
  const initialUsage = buildUsageMetadata({
    feature,
    policy,
    bounds,
    scopes: initialScopes,
    consumed: { requests: safeRequestCost, tokens: safeTokenCost },
  });

  const allScopesInState = (targetState) =>
    reservedSpecs.every((spec) => scopeStates.get(spec.key) === targetState);

  const rollback = async () => {
    if (settlementMode === "reconcile") {
      if (allScopesInState("reconciled")) return;
      throw new AppError("Cannot roll back an AI quota reservation after reconciliation has started.", 409);
    }
    settlementMode = "rollback";
    if (allScopesInState("rolled_back")) return;

    const failures = await rollbackReservedScopes({
      store,
      reservedSpecs,
      scopeStates,
      windowStart: bounds.windowStart,
      requestCost: safeRequestCost,
      tokenCost: safeTokenCost,
    });
    if (failures.length > 0) {
      throw createPartialSettlementError("rollback", failures);
    }
  };

  const reconcile = async (actualTokens) => {
    if (settlementMode === "rollback") {
      throw new AppError("Cannot reconcile an AI quota reservation after rollback has started.", 409);
    }
    settlementMode = "reconcile";

    if (allScopesInState("reconciled") && finalUsage) {
      return finalUsage;
    }

    // Lock actualTokens on first call so retries converge every scope to the same count.
    if (lockedActualTokens === null) {
      lockedActualTokens = Math.max(0, Math.ceil(Number(actualTokens) || 0));
    }

    const failures = [];
    for (const spec of reservedSpecs) {
      if (scopeStates.get(spec.key) === "reconciled") continue;

      try {
        const updated = await store.reconcileBucket({
          spec,
          windowStart: bounds.windowStart,
          reservedTokens: safeTokenCost,
          actualTokens: lockedActualTokens,
        });
        scopeStates.set(spec.key, "reconciled");
        if (updated) reconciledBuckets.set(spec.key, updated);
      } catch (error) {
        failures.push({ spec, error });
        console.error(
          "[AI Usage Policy] Failed to reconcile reservation for scope %s: %s",
          spec.key,
          error?.message || error
        );
      }
    }

    if (failures.length > 0) {
      throw createPartialSettlementError("reconciliation", failures);
    }

    const finalScopes = specs.map((spec) =>
      serializeScopeSnapshot(spec, reconciledBuckets.get(spec.key) || reservedBuckets.get(spec.key))
    );
    finalUsage = buildUsageMetadata({
      feature,
      policy,
      bounds,
      scopes: finalScopes,
      consumed: { requests: safeRequestCost, tokens: lockedActualTokens },
    });
    applyAiUsageHeaders(res, finalUsage);
    return finalUsage;
  };

  return {
    aiUsage: initialUsage,
    reconcile,
    rollback,
  };
}

async function reconcileWithSingleRetry(reservation, actualTokens) {
  try {
    return await reservation.reconcile(actualTokens);
  } catch (firstErr) {
    if (firstErr?.code !== "AI_USAGE_RECONCILE_FAILED") {
      throw firstErr;
    }
    // Retry only the scopes that failed on the first attempt.
    return reservation.reconcile(actualTokens);
  }
}

/**
 * Reserves quota for a synchronous AI provider call, runs `workFn(ctx)`, and
 * reconciles actual token usage once the call settles.
 */
async function executeWithAiQuota(options, workFn) {
  const {
    estimatedInputTokens = 0,
    estimatedOutputTokens = 0,
    estimatedTokens = Math.max(0, Math.ceil(estimatedInputTokens + estimatedOutputTokens)),
  } = options;

  const reservation = await reserveAiQuota({
    ...options,
    estimatedTokens,
  });

  let actualTokens = 0;
  let recordedCount = 0;

  const ctx = {
    recordUsage(aiResponse, fallbackInputTokens = estimatedInputTokens) {
      recordedCount += 1;
      actualTokens += extractResponseTokens(aiResponse, fallbackInputTokens);
    },
    addTokens(tokens) {
      recordedCount += 1;
      actualTokens += Math.max(0, Math.ceil(Number(tokens) || 0));
    },
    hasRecordedUsage: () => recordedCount > 0,
    getReservedUsage: () => reservation.aiUsage,
  };

  let result;
  try {
    result = await workFn(ctx);
  } catch (err) {
    // Release unused token reservations on pre-response provider failures while
    // retaining the request count so failing callers cannot bypass rate limits.
    try {
      await reconcileWithSingleRetry(reservation, recordedCount > 0 ? actualTokens : 0);
    } catch (reconcileErr) {
      console.error("[AI Usage Policy] Failed to reconcile usage after error:", reconcileErr?.message || reconcileErr);
    }
    throw err;
  }

  const tokensToCharge = recordedCount > 0 ? actualTokens : estimatedTokens;
  const aiUsage = await reconcileWithSingleRetry(reservation, tokensToCharge);
  return { result, aiUsage };
}

function mapProviderError(aiErr, {
  creditsMessage = "AI credits exhausted. Please top up your OpenRouter balance.",
  rateLimitMessage = "Upstream AI provider rate limit reached. Please try again in a moment.",
  timeoutMessage = "AI request timed out. Please try again.",
} = {}) {
  const status = aiErr?.status || aiErr?.response?.status;
  if (status === 402) {
    const err = new AppError(creditsMessage, 402);
    err.code = "INSUFFICIENT_CREDITS";
    return err;
  }
  if (status === 429) {
    const err = new AppError(rateLimitMessage, 429);
    err.code = AI_PROVIDER_RATE_LIMIT_CODE;
    return err;
  }
  if (aiErr?.code === "ECONNABORTED" || aiErr?.code === "ETIMEDOUT") {
    const err = new AppError(timeoutMessage, 504);
    err.code = "TIMEOUT";
    return err;
  }
  return aiErr;
}

module.exports = {
  AI_FEATURES,
  AI_QUOTA_ERROR_CODE,
  AI_PROVIDER_RATE_LIMIT_CODE,
  EXPOSED_AI_QUOTA_HEADERS,
  AiUsageError,
  MongoAiUsageStore,
  MemoryAiUsageStore,
  getPolicyConfig,
  getWindowBounds,
  normalizeIp,
  hashIpScopeId,
  estimateTokensFromMessages,
  extractResponseTokens,
  formatRetryDuration,
  applyAiUsageHeaders,
  getAiUsageStatus,
  reserveAiQuota,
  executeWithAiQuota,
  mapProviderError,
  getStore,
  setAiUsageStore,
  resetAiUsageStore,
};
