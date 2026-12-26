import { resolveRoundDateInputs } from "./roundDateInputs.js";

export const SCORING_MODE_OPTIONS = [
  {
    value: "elimination",
    label: "Elimination (Current Round)",
    description:
      "Evaluates each submission using only this round's score against the advancement threshold.",
  },
  {
    value: "accumulative",
    label: "Accumulative (Cumulative Average)",
    description:
      "Averages scores across this round and prior non-cancelled rounds up to this round.",
  },
];

const VALID_SCORING_MODES = new Set(SCORING_MODE_OPTIONS.map((opt) => opt.value));
const ADVANCE_ELIGIBLE_STATUSES = new Set(["active", "completed"]);

export function getScoringModeOption(scoringMode) {
  return (
    SCORING_MODE_OPTIONS.find((opt) => opt.value === scoringMode) ||
    SCORING_MODE_OPTIONS[0]
  );
}

function parseFiniteNumber(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isBlankValue(raw) {
  return (
    raw === undefined ||
    raw === null ||
    (typeof raw === "string" && raw.trim() === "")
  );
}

/**
 * Validates round form fields, scoring configuration, and chronological dates.
 */
export function validateRoundConfig(formData = {}, existingRound = {}) {
  const errors = {};
  const data = formData && typeof formData === "object" ? formData : {};
  const existing =
    existingRound && typeof existingRound === "object" ? existingRound : {};

  const trimmedName = typeof data.name === "string" ? data.name.trim() : "";
  if (!trimmedName) {
    errors.name = "Round name is required.";
  } else if (trimmedName.length > 100) {
    errors.name = "Round name cannot exceed 100 characters.";
  }

  if (!isBlankValue(data.order)) {
    const parsedOrder = parseFiniteNumber(data.order);
    if (parsedOrder === null) {
      errors.order = "Round order must be a valid finite number.";
    }
  }

  const resolvedScoringMode =
    data.scoringMode === undefined
      ? existing.scoringMode ?? "elimination"
      : data.scoringMode;
  if (!VALID_SCORING_MODES.has(resolvedScoringMode)) {
    errors.scoringMode =
      "Scoring mode must be either elimination or accumulative.";
  }

  const rawThreshold =
    data.autoAdvanceThreshold === undefined
      ? existing.autoAdvanceThreshold
      : data.autoAdvanceThreshold;
  const parsedThreshold = parseFiniteNumber(rawThreshold);
  if (
    parsedThreshold === null ||
    parsedThreshold < 0 ||
    parsedThreshold > 100
  ) {
    errors.autoAdvanceThreshold =
      "Auto-advance threshold must be a finite number between 0 and 100.";
  }

  const resolvedDates = resolveRoundDateInputs(data, existing);
  const { startDate, endDate, submissionDeadline } = resolvedDates;

  if (startDate && Number.isNaN(startDate.getTime())) {
    errors.startDate = "Please enter a valid start date and time.";
  }
  if (endDate && Number.isNaN(endDate.getTime())) {
    errors.endDate = "Please enter a valid end date and time.";
  }
  if (submissionDeadline && Number.isNaN(submissionDeadline.getTime())) {
    errors.submissionDeadline =
      "Please enter a valid submission deadline and time.";
  }

  if (
    !errors.startDate &&
    !errors.endDate &&
    startDate &&
    endDate &&
    startDate >= endDate
  ) {
    errors.endDate = "Round start date must be earlier than end date.";
  }

  if (
    !errors.endDate &&
    !errors.submissionDeadline &&
    submissionDeadline &&
    endDate &&
    submissionDeadline > endDate
  ) {
    errors.submissionDeadline =
      "Submission deadline must be at or before the round end date.";
  }

  const errorMessages = Object.values(errors);
  return {
    valid: errorMessages.length === 0,
    errors,
    firstError: errorMessages.length > 0 ? errorMessages[0] : null,
    resolvedDates,
  };
}

/**
 * Builds a clean POST/PUT request body for /api/rounds endpoints.
 */
export function buildRoundPayload(
  formData = {},
  existingRound = {},
  resolvedDates = null
) {
  const data = formData && typeof formData === "object" ? formData : {};
  const existing =
    existingRound && typeof existingRound === "object" ? existingRound : {};
  const dates = resolvedDates || resolveRoundDateInputs(data, existing);

  const toIsoOrNull = (value) =>
    value instanceof Date && !Number.isNaN(value.getTime())
      ? value.toISOString()
      : null;

  const rawScoringMode =
    data.scoringMode === undefined
      ? existing.scoringMode ?? "elimination"
      : data.scoringMode;
  const scoringMode = VALID_SCORING_MODES.has(rawScoringMode)
    ? rawScoringMode
    : "elimination";

  const rawThreshold =
    data.autoAdvanceThreshold === undefined
      ? existing.autoAdvanceThreshold ?? 75
      : data.autoAdvanceThreshold;
  const parsedThreshold = parseFiniteNumber(rawThreshold);
  const normalizedThreshold =
    parsedThreshold === null ? 75 : parsedThreshold === 0 ? 0 : parsedThreshold;

  const payload = {
    name: typeof data.name === "string" ? data.name.trim() : "",
    description:
      typeof data.description === "string" ? data.description.trim() : "",
    roundType: data.roundType || existing.roundType || "online",
    status: data.status || existing.status || "upcoming",
    scoringMode,
    autoAdvanceThreshold: normalizedThreshold,
    startDate: toIsoOrNull(dates.startDate),
    endDate: toIsoOrNull(dates.endDate),
    submissionDeadline: toIsoOrNull(dates.submissionDeadline),
    isPublic:
      data.isPublic !== undefined
        ? Boolean(data.isPublic)
        : existing.isPublic !== undefined
          ? Boolean(existing.isPublic)
          : true,
  };

  if (!isBlankValue(data.order)) {
    const parsedOrder = parseFiniteNumber(data.order);
    if (parsedOrder !== null) {
      payload.order = parsedOrder === 0 ? 0 : parsedOrder;
    }
  }

  if (isBlankValue(data.maxParticipants)) {
    payload.maxParticipants = null;
  } else {
    const parsedMax = parseFiniteNumber(data.maxParticipants);
    if (parsedMax !== null) {
      payload.maxParticipants = parsedMax === 0 ? 0 : parsedMax;
    }
  }

  return payload;
}

/**
 * Checks whether a round's current status permits running advancement.
 */
export function canAdvanceRound(round) {
  if (!round || typeof round !== "object" || !round.status) {
    return {
      eligible: false,
      reason: "Round details are unavailable.",
    };
  }

  if (ADVANCE_ELIGIBLE_STATUSES.has(round.status)) {
    return {
      eligible: true,
      reason: "",
    };
  }

  return {
    eligible: false,
    reason: `Round cannot be advanced while status is "${round.status}". Round must be active or completed.`,
  };
}

/**
 * Builds organizer confirmation dialog copy summarizing round advancement rules.
 */
export function getAdvanceConfirmationSummary(round = {}) {
  const scoringMode = VALID_SCORING_MODES.has(round?.scoringMode)
    ? round.scoringMode
    : "elimination";
  const parsedThreshold = parseFiniteNumber(round?.autoAdvanceThreshold);
  const threshold =
    parsedThreshold !== null && parsedThreshold >= 0 && parsedThreshold <= 100
      ? parsedThreshold === 0
        ? 0
        : parsedThreshold
      : 75;
  const roundName =
    typeof round?.name === "string" && round.name.trim()
      ? round.name.trim()
      : "this round";

  const modeOption = getScoringModeOption(scoringMode);
  const modeBullet =
    scoringMode === "accumulative"
      ? "Scoring Mode — Accumulative: Averages valid scores across non-cancelled rounds up to this round (submissions rejected in a prior round without manual override or missing required scores are skipped)."
      : "Scoring Mode — Elimination: Evaluates each submission using only this round's effective score (latest judge override or completed AI screening).";

  return {
    title: `Advance "${roundName}"?`,
    body: `This will evaluate submissions using ${modeOption.label} with an inclusive >= ${threshold}% threshold.`,
    bullets: [
      modeBullet,
      `Inclusive Threshold (>= ${threshold}%): Submissions scoring ${threshold}% or higher are shortlisted; scores below ${threshold}% are rejected.`,
      "Manual Overrides Preserved: Existing organizer manual status decisions (shortlisted, rejected, or winner) are preserved and never overwritten.",
      "No Auto-Created Submissions: Advancement updates statuses in this round only and does not automatically create submissions for the next round.",
    ],
  };
}

/**
 * Normalizes the response payload from POST /api/rounds/:roundId/advance.
 */
export function formatAdvancementResult(data) {
  const src = data && typeof data === "object" ? data : {};
  const toCount = (value) => {
    const parsed = parseFiniteNumber(value);
    return parsed !== null && parsed >= 0 ? parsed : 0;
  };

  const scoringMode = VALID_SCORING_MODES.has(src.scoringMode)
    ? src.scoringMode
    : VALID_SCORING_MODES.has(src.round?.scoringMode)
      ? src.round.scoringMode
      : "elimination";

  const rawThreshold =
    src.threshold !== undefined
      ? src.threshold
      : src.round?.autoAdvanceThreshold;
  const parsedThreshold = parseFiniteNumber(rawThreshold);
  const threshold =
    parsedThreshold !== null && parsedThreshold >= 0 && parsedThreshold <= 100
      ? parsedThreshold === 0
        ? 0
        : parsedThreshold
      : 75;

  const decisions = Array.isArray(src.decisions)
    ? src.decisions.filter(Boolean).map((d) => {
        const score = parseFiniteNumber(d.effectiveScore);
        const decisionThreshold = parseFiniteNumber(d.threshold);
        return {
          submissionId: d.submissionId ? String(d.submissionId) : "",
          participantId: d.participantId ? String(d.participantId) : "",
          registrationId: d.registrationId ? String(d.registrationId) : null,
          effectiveScore: score,
          scoringMode: VALID_SCORING_MODES.has(d.scoringMode)
            ? d.scoringMode
            : scoringMode,
          threshold: decisionThreshold !== null ? decisionThreshold : threshold,
          outcome: typeof d.outcome === "string" ? d.outcome : "skipped",
          reason: typeof d.reason === "string" ? d.reason : "",
          scoreSource:
            typeof d.scoreSource === "string" ? d.scoreSource : "none",
          scoreTimestamp: d.scoreTimestamp || null,
          roundScores: Array.isArray(d.roundScores) ? d.roundScores : [],
          previousStatus: d.previousStatus ?? null,
          nextStatus: d.nextStatus ?? null,
          manualOverridePreserved: Boolean(d.manualOverridePreserved),
          decidedAt: d.decidedAt || null,
        };
      })
    : [];

  return {
    advancementId: src.advancementId ? String(src.advancementId) : null,
    roundId: src.roundId
      ? String(src.roundId)
      : src.round?._id
        ? String(src.round._id)
        : null,
    round: src.round || null,
    idempotentReplay: Boolean(src.idempotentReplay),
    scoringMode,
    threshold,
    totalSubmissions: toCount(
      src.totalSubmissions !== undefined
        ? src.totalSubmissions
        : decisions.length
    ),
    qualifiedCount: toCount(src.qualifiedCount),
    eliminatedCount: toCount(src.eliminatedCount),
    skippedCount: toCount(src.skippedCount),
    preservedOverrideCount: toCount(src.preservedOverrideCount),
    updatedCount: toCount(src.updatedCount),
    actor: src.actor ? String(src.actor) : null,
    executedAt: src.executedAt || null,
    decisions,
  };
}

/**
 * Extracts user-facing error message and blocking submission IDs from advancement API errors.
 */
export function extractAdvancementError(
  err,
  fallback = "Failed to advance round."
) {
  const data = err?.response?.data;
  const message =
    (typeof data?.message === "string" && data.message.trim()) ||
    (typeof err?.message === "string" && err.message.trim()) ||
    fallback;

  const rawErrors = Array.isArray(data?.errors)
    ? data.errors
    : Array.isArray(err?.errors)
      ? err.errors
      : [];

  const blockingIds = [];
  const seen = new Set();

  for (const item of rawErrors) {
    const id =
      typeof item === "string"
        ? item.trim()
        : item?.submissionId !== undefined && item?.submissionId !== null
          ? String(item.submissionId).trim()
          : "";
    if (id && !seen.has(id)) {
      seen.add(id);
      blockingIds.push(id);
    }
  }

  return { message, blockingIds };
}
