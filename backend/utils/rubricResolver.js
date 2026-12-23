const crypto = require("crypto");
const mongoose = require("mongoose");
const { z } = require("zod");
const Round = require("../models/Round");
const Event = require("../models/Event");

const RUBRIC_SOURCES = Object.freeze({
  ROUND: "round",
  EVENT: "event",
  DEFAULT: "default",
});

const WEIGHT_SUM_TARGET = 100;
const WEIGHT_SUM_TOLERANCE = 1;

const evaluationCriteriaSchema = z.array(
  z.object({
    name: z.string().trim().min(1, "Criterion name is required."),
    description: z
      .string()
      .trim()
      .nullish()
      .transform((value) => value ?? ""),
    weight: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() !== ""
          ? Number(value)
          : value,
      z.number().finite().min(0).max(100)
    ),
  })
);

function extractId(ref) {
  if (!ref) return null;
  if (typeof ref === "string") {
    const trimmed = ref.trim();
    return trimmed || null;
  }
  if (typeof ref === "object") {
    if (ref._bsontype === "ObjectId" || ref instanceof mongoose.Types.ObjectId) {
      return String(ref);
    }
    if (ref._id != null && ref._id !== ref) {
      return extractId(ref._id);
    }
    if (typeof ref.toString === "function" && ref.toString !== Object.prototype.toString) {
      const str = String(ref).trim();
      return str && str !== "[object Object]" ? str : null;
    }
    return null;
  }
  return String(ref);
}

async function execLeanQuery(query, projection) {
  let current = query;
  if (current && typeof current.select === "function" && projection) {
    current = current.select(projection);
  }
  if (current && typeof current.lean === "function") {
    current = current.lean();
  }
  return current;
}

function cloneCriteria(criteria = []) {
  return criteria.map((criterion) => ({
    name: criterion.name,
    description: criterion.description ?? "",
    weight: criterion.weight,
  }));
}

/**
 * Validates and normalizes an array of evaluation rubric criteria using the
 * repository's Zod schema and weight-sum tolerance (+/- 1 around 100).
 */
function validateEvaluationCriteria(criteria, { allowEmpty = true } = {}) {
  if (!Array.isArray(criteria)) {
    return {
      valid: false,
      reason: "not_an_array",
      errorMessage: "Please provide an array of evaluation criteria.",
    };
  }

  const parsed = evaluationCriteriaSchema.safeParse(criteria);
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    const [index, field] = path;
    const fieldLabel = field ? ` ${field}` : "";
    return {
      valid: false,
      reason: "schema_invalid",
      errorMessage: `Invalid evaluation criterion ${index + 1}${fieldLabel}. ${message}`,
    };
  }

  if (parsed.data.length === 0) {
    if (allowEmpty) {
      return { valid: true, criteria: [], totalWeight: 0 };
    }
    return {
      valid: false,
      reason: "empty",
      errorMessage: "Evaluation rubric must contain at least one criterion.",
    };
  }

  const totalWeight = parsed.data.reduce(
    (sum, criterion) => sum + criterion.weight,
    0
  );

  if (Math.abs(totalWeight - WEIGHT_SUM_TARGET) > WEIGHT_SUM_TOLERANCE) {
    return {
      valid: false,
      reason: "invalid_weight_sum",
      totalWeight,
      errorMessage: `Evaluation criteria weights must sum to 100. Current total: ${totalWeight}`,
    };
  }

  return {
    valid: true,
    criteria: cloneCriteria(parsed.data),
    totalWeight,
  };
}

/**
 * Produces a deterministic SHA-256 content hash for a resolved rubric.
 */
function computeRubricVersion({ source, roundId = null, criteria = [] }) {
  const canonicalPayload = JSON.stringify({
    schemaVersion: 1,
    source,
    roundId: source === RUBRIC_SOURCES.ROUND ? roundId : null,
    criteria: cloneCriteria(criteria),
  });

  return crypto.createHash("sha256").update(canonicalPayload).digest("hex");
}

function createRubricSnapshot(resolvedRubric, resolvedAt = new Date()) {
  const source = resolvedRubric?.source || RUBRIC_SOURCES.DEFAULT;
  const roundId =
    source === RUBRIC_SOURCES.ROUND && resolvedRubric?.roundId
      ? String(resolvedRubric.roundId)
      : null;
  const eventId = resolvedRubric?.eventId ? String(resolvedRubric.eventId) : null;
  const criteria = cloneCriteria(resolvedRubric?.criteria || []);
  const version =
    resolvedRubric?.version ||
    computeRubricVersion({ source, roundId, criteria });

  return {
    source,
    roundId,
    eventId,
    version,
    criteria,
    resolvedAt: resolvedAt instanceof Date ? new Date(resolvedAt.getTime()) : new Date(resolvedAt),
  };
}

async function loadRoundForEvent(submissionRound, eventId) {
  if (!submissionRound || !eventId) return null;

  if (
    typeof submissionRound === "object" &&
    Array.isArray(submissionRound.rubrics) &&
    submissionRound.event != null
  ) {
    return extractId(submissionRound.event) === eventId ? submissionRound : null;
  }

  const roundId = extractId(submissionRound);
  if (!roundId) return null;

  try {
    const round = await execLeanQuery(
      Round.findOne({ _id: { $eq: roundId }, event: { $eq: eventId } }),
      "event rubrics"
    );
    if (!round || extractId(round.event) !== eventId) {
      return null;
    }
    return round;
  } catch (_) {
    return null;
  }
}

async function loadEventCriteria(submissionEvent, eventId) {
  if (!submissionEvent) return null;

  if (
    typeof submissionEvent === "object" &&
    Array.isArray(submissionEvent.evaluationCriteria)
  ) {
    return submissionEvent.evaluationCriteria;
  }

  if (!eventId) return null;

  try {
    const event = await execLeanQuery(
      Event.findById(eventId),
      "evaluationCriteria"
    );
    return event?.evaluationCriteria ?? null;
  } catch (_) {
    return null;
  }
}

/**
 * Resolves the effective evaluation rubric for a submission with deterministic
 * precedence:
 *   1. Valid custom rubric on the submission's associated round (owned by event)
 *   2. Valid event-level evaluationCriteria
 *   3. Existing default rubric (empty custom criteria; standard prompt)
 */
async function resolveEvaluationRubric(submission) {
  const eventId = extractId(submission?.event);
  const roundId = extractId(submission?.round);

  // 1. Round-level custom rubric (only when round belongs to submission's event)
  if (submission?.round && eventId) {
    const round = await loadRoundForEvent(submission.round, eventId);
    if (round && Array.isArray(round.rubrics)) {
      const roundValidation = validateEvaluationCriteria(round.rubrics, {
        allowEmpty: false,
      });
      if (roundValidation.valid) {
        const resolvedRoundId = extractId(round) || roundId;
        return {
          source: RUBRIC_SOURCES.ROUND,
          roundId: resolvedRoundId,
          eventId,
          criteria: roundValidation.criteria,
          version: computeRubricVersion({
            source: RUBRIC_SOURCES.ROUND,
            roundId: resolvedRoundId,
            criteria: roundValidation.criteria,
          }),
        };
      }
    }
  }

  // 2. Event-level evaluationCriteria
  if (submission?.event) {
    const eventCriteria = await loadEventCriteria(submission.event, eventId);
    if (eventCriteria) {
      const eventValidation = validateEvaluationCriteria(eventCriteria, {
        allowEmpty: false,
      });
      if (eventValidation.valid) {
        return {
          source: RUBRIC_SOURCES.EVENT,
          roundId: null,
          eventId,
          criteria: eventValidation.criteria,
          version: computeRubricVersion({
            source: RUBRIC_SOURCES.EVENT,
            roundId: null,
            criteria: eventValidation.criteria,
          }),
        };
      }
    }
  }

  // 3. Default rubric (standard evaluation prompt without invented criteria)
  return {
    source: RUBRIC_SOURCES.DEFAULT,
    roundId: null,
    eventId,
    criteria: [],
    version: computeRubricVersion({
      source: RUBRIC_SOURCES.DEFAULT,
      roundId: null,
      criteria: [],
    }),
  };
}

module.exports = {
  RUBRIC_SOURCES,
  evaluationCriteriaSchema,
  validateEvaluationCriteria,
  computeRubricVersion,
  createRubricSnapshot,
  resolveEvaluationRubric,
};
