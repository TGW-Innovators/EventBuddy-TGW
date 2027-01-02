const mongoose = require("mongoose");
const EventAudit = require("../models/EventAudit");

const AUDIT_ACTIONS = Object.freeze({
  CREATED: "event.created",
  UPDATED: "event.updated",
  STATUS_CHANGED: "event.status_changed",
  JUDGE_ADDED: "event.judge_added",
  JUDGE_REMOVED: "event.judge_removed",
  RUBRIC_UPDATED: "event.rubric_updated",
  BANNER_UPDATED: "event.banner_updated",
});

const AUDIT_ALLOWLIST = Object.freeze([
  "title",
  "description",
  "category",
  "eventType",
  "location",
  "locationGeo",
  "virtualLink",
  "bannerUrl",
  "registrationStart",
  "registrationEnd",
  "eventStart",
  "eventEnd",
  "submissionDeadline",
  "maxParticipants",
  "status",
  "visibility",
  "allowSolo",
  "allowTeam",
  "minTeamSize",
  "maxTeamSize",
  "evaluationCriteria",
  "judges",
]);

const REDACTED_KEYS = new Set([
  "password",
  "otp",
  "otpExpiry",
  "otpAttempts",
  "otpLockUntil",
  "resetPasswordToken",
  "resetPasswordExpiry",
  "jwt",
  "token",
  "secret",
  "authorization",
  "apiKey",
  "api_key",
  "clientSecret",
  "secretKey",
]);

function sanitizeAuditValue(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") return String(value);
  if (typeof value === "object" && typeof value.toHexString === "function") {
    return value.toHexString();
  }
  if (Buffer.isBuffer(value)) return "[REDACTED]";
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeAuditValue(entry, seen));
  }

  const source = typeof value.toObject === "function" ? value.toObject() : value;
  const output = {};
  for (const key of Object.keys(source).sort()) {
    if (REDACTED_KEYS.has(key)) {
      output[key] = "[REDACTED]";
    } else {
      output[key] = sanitizeAuditValue(source[key], seen);
    }
  }
  return output;
}

function getFieldValue(source, field) {
  if (source === null || source === undefined) return undefined;
  if (typeof source.get === "function" && source.get(field) !== undefined) {
    return source.get(field);
  }
  return source[field];
}

function fieldValuesEqual(before, after) {
  return JSON.stringify(sanitizeAuditValue(before)) === JSON.stringify(sanitizeAuditValue(after));
}

function buildFieldChanges(before, after, fields = AUDIT_ALLOWLIST) {
  const allowed = new Set(AUDIT_ALLOWLIST);
  const changes = [];

  for (const field of fields) {
    if (!allowed.has(field)) continue;
    const beforeValue = getFieldValue(before, field);
    const afterValue = getFieldValue(after, field);
    if (fieldValuesEqual(beforeValue, afterValue)) continue;
    changes.push({
      field,
      before: sanitizeAuditValue(beforeValue),
      after: sanitizeAuditValue(afterValue),
    });
  }

  return changes;
}

async function recordEventAudit({
  actorId,
  eventId,
  action,
  before,
  after,
  fields = AUDIT_ALLOWLIST,
  timestamp = new Date(),
  session,
}) {
  if (!actorId || !eventId || !action) {
    throw new Error("Event audit requires actorId, eventId, and action.");
  }

  const entry = {
    actor: actorId,
    event: eventId,
    action,
    timestamp,
    changes: buildFieldChanges(before, after, fields),
  };

  if (session) {
    const [created] = await EventAudit.create([entry], { session });
    return created;
  }

  return EventAudit.create(entry);
}

async function runWithEventAuditTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  AUDIT_ACTIONS,
  AUDIT_ALLOWLIST,
  buildFieldChanges,
  sanitizeAuditValue,
  recordEventAudit,
  runWithEventAuditTransaction,
};
