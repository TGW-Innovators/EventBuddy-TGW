import policy from "../../../shared/aiUsagePolicy.json" with { type: "json" };

export const aiUsagePolicy = policy;

const getHeader = (headers, name) => {
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name);
  const target = name.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === target);
  return key ? headers[key] : undefined;
};

const toNumber = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function formatRetryWait(seconds) {
  const safeSeconds = Math.max(1, Math.ceil(Number(seconds) || 1));
  if (safeSeconds < 60) return `${safeSeconds}s`;
  const minutes = Math.ceil(safeSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(safeSeconds / 3600);
  const remMinutes = Math.ceil((safeSeconds % 3600) / 60);
  return remMinutes > 0 && remMinutes < 60 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export function getSecondsUntilReset(aiUsage, nowMs = Date.now()) {
  if (!aiUsage) return null;
  if (aiUsage.resetAt) {
    const resetMs = Date.parse(aiUsage.resetAt);
    if (Number.isFinite(resetMs)) {
      return Math.max(0, Math.ceil((resetMs - nowMs) / 1000));
    }
  }
  const fallback = toNumber(aiUsage.retryAfterSeconds);
  return fallback !== null ? Math.max(0, Math.ceil(fallback)) : null;
}

export function extractAiUsage(responseOrError) {
  const response = responseOrError?.response || responseOrError;
  if (!response) return null;

  const payload = response.data?.aiUsage;
  if (payload && typeof payload === "object") {
    return payload;
  }

  const headers = response.headers;
  const feature = getHeader(headers, "x-ai-quota-feature");
  const limitRequests = toNumber(getHeader(headers, "x-ai-quota-limit-requests"));
  const remainingRequests = toNumber(getHeader(headers, "x-ai-quota-remaining-requests"));
  const limitTokens = toNumber(getHeader(headers, "x-ai-quota-limit-tokens"));
  const remainingTokens = toNumber(getHeader(headers, "x-ai-quota-remaining-tokens"));
  const resetAt = getHeader(headers, "x-ai-quota-reset") || null;
  const windowMs = toNumber(getHeader(headers, "x-ai-quota-window-ms"));
  const retryAfterSeconds = toNumber(getHeader(headers, "retry-after"));

  if (!feature && limitRequests === null && limitTokens === null) {
    return null;
  }

  return {
    feature: feature || null,
    policy: getHeader(headers, "x-ai-quota-policy") || policy.policyId,
    windowMs: windowMs ?? policy.windowMs,
    resetAt,
    retryAfterSeconds,
    exceeded: response.status === 429,
    bindingScope: getHeader(headers, "x-ai-quota-scope") || null,
    limits: {
      requests:
        limitRequests !== null && remainingRequests !== null
          ? {
              limit: limitRequests,
              used: Math.max(0, limitRequests - remainingRequests),
              remaining: remainingRequests,
            }
          : null,
      tokens:
        limitTokens !== null && remainingTokens !== null
          ? {
              limit: limitTokens,
              used: Math.max(0, limitTokens - remainingTokens),
              remaining: remainingTokens,
            }
          : null,
    },
    scopes: [],
  };
}

export function formatAiQuotaError(error, fallbackMessage = "AI request failed.") {
  const serverMessage = error?.response?.data?.message;
  const aiUsage = extractAiUsage(error);

  if (error?.response?.status === 429 && aiUsage?.exceeded) {
    if (serverMessage) return serverMessage;
    const waitSeconds = getSecondsUntilReset(aiUsage);
    const waitText = waitSeconds ? ` Retry in ${formatRetryWait(waitSeconds)}.` : "";
    return `AI usage quota reached.${waitText}`;
  }

  if (error?.response?.status === 429) {
    const retryAfter = toNumber(error?.response?.headers?.["retry-after"] ?? error?.response?.headers?.get?.("retry-after"));
    const base = serverMessage || "Too many requests. Please wait a few moments.";
    if (retryAfter && !/retry in/i.test(base)) {
      return `${base} Retry in ${formatRetryWait(retryAfter)}.`;
    }
    return base;
  }

  return serverMessage || fallbackMessage;
}

export function formatTokenCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  if (num >= 1000) {
    return `${(num / 1000).toFixed(num % 1000 === 0 ? 0 : 1)}k`;
  }
  return String(Math.round(num));
}
