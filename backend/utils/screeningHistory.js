const mongoose = require("mongoose");

function toPlainObject(value) {
  if (!value || typeof value !== "object") return value;
  if (value._bsontype === "ObjectId" || value instanceof mongoose.Types.ObjectId) {
    return String(value);
  }
  if (typeof value.toObject === "function") {
    return value.toObject({ depopulate: true });
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.from(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => toPlainObject(item));
  }

  const copy = {};
  for (const [key, val] of Object.entries(value)) {
    copy[key] = toPlainObject(val);
  }
  return copy;
}

function cloneRubricSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;

  return {
    source: snapshot.source ?? null,
    roundId: snapshot.roundId != null ? String(snapshot.roundId) : null,
    eventId: snapshot.eventId != null ? String(snapshot.eventId) : null,
    version: snapshot.version ?? null,
    criteria: Array.isArray(snapshot.criteria)
      ? snapshot.criteria.map((criterion) => ({
          name: criterion.name,
          description: criterion.description ?? "",
          weight: criterion.weight,
        }))
      : [],
    resolvedAt: snapshot.resolvedAt ? new Date(snapshot.resolvedAt) : null,
  };
}

function toTimestampMs(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Converts a submission's current completed aiAnalysis into an immutable,
 * self-contained historical entry. Returns null when no completed screening
 * exists yet.
 */
function createScreeningHistoryEntry(submission) {
  const analysis = submission?.aiAnalysis
    ? toPlainObject(submission.aiAnalysis)
    : null;

  if (!analysis || !analysis.screenedAt) {
    return null;
  }

  const rest = { ...analysis };
  delete rest.screeningHistory;

  return {
    ...rest,
    screenedAt: new Date(analysis.screenedAt),
    screeningRunId: rest.screeningRunId || null,
    rubricSnapshot: cloneRubricSnapshot(rest.rubricSnapshot),
    aiScore:
      typeof submission.aiScore === "number"
        ? submission.aiScore
        : typeof rest.aiScore === "number"
          ? rest.aiScore
          : null,
  };
}

function isSameHistoryEntry(existing, candidate) {
  if (!existing || !candidate) return false;

  if (existing.screeningRunId && candidate.screeningRunId) {
    return existing.screeningRunId === candidate.screeningRunId;
  }

  // Legacy entries without screeningRunId: match by screened timestamp, score,
  // summary, and snapshot version so retries never duplicate the same run.
  const existingTime = toTimestampMs(existing.screenedAt);
  const candidateTime = toTimestampMs(candidate.screenedAt);
  if (existingTime === null || candidateTime === null || existingTime !== candidateTime) {
    return false;
  }

  return (
    (existing.overallScore ?? null) === (candidate.overallScore ?? null) &&
    (existing.summary || "") === (candidate.summary || "") &&
    (existing.rubricSnapshot?.version ?? null) ===
      (candidate.rubricSnapshot?.version ?? null)
  );
}

/**
 * Returns the next screeningHistory array with the submission's current
 * completed screening archived idempotently (no duplicate entries on retries).
 */
function buildNextScreeningHistory(submission) {
  const rawHistory = Array.isArray(submission?.aiAnalysis?.screeningHistory)
    ? submission.aiAnalysis.screeningHistory
    : [];

  const existingHistory = rawHistory.map((item) => {
    const plain = toPlainObject(item);
    if (plain && typeof plain === "object" && plain.rubricSnapshot) {
      plain.rubricSnapshot = cloneRubricSnapshot(plain.rubricSnapshot);
    }
    return plain;
  });

  const candidate = createScreeningHistoryEntry(submission);
  if (!candidate) {
    return existingHistory;
  }

  if (existingHistory.some((item) => isSameHistoryEntry(item, candidate))) {
    return existingHistory;
  }

  return [...existingHistory, candidate];
}

function archiveScreeningResultOnSubmission(submission) {
  if (!submission?.aiAnalysis || !submission.aiAnalysis.screenedAt) {
    return false;
  }

  const nextHistory = buildNextScreeningHistory(submission);
  const prevLength = Array.isArray(submission.aiAnalysis.screeningHistory)
    ? submission.aiAnalysis.screeningHistory.length
    : 0;

  submission.aiAnalysis.screeningHistory = nextHistory;
  return nextHistory.length > prevLength;
}

module.exports = {
  cloneRubricSnapshot,
  createScreeningHistoryEntry,
  isSameHistoryEntry,
  buildNextScreeningHistory,
  archiveScreeningResultOnSubmission,
};
