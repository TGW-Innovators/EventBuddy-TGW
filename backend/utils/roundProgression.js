const crypto = require("crypto");
const {
  isEligibleForAiShortlist,
  isSubmissionShortlisted,
  applySubmissionStatusTransition,
} = require("./shortlistEligibility");

const ALLOWED_ADVANCE_ROUND_STATUSES = new Set(["active", "completed"]);
const INCOMPLETE_SCREENING_STATUSES = new Set(["queued", "processing"]);
const INCOMPLETE_SUBMISSION_STATUSES = new Set([
  "screening_pending",
  "screening",
]);
const MANUAL_ADVANCEMENT_STATUSES = new Set([
  "shortlisted",
  "winner",
  "rejected",
]);

function toIdString(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (value._id) return String(value._id);
  return String(value);
}

function toValidDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isValidScoreNumber(value) {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
  );
}

function isSubmissionScreeningIncomplete(submission) {
  if (!submission) return false;
  return (
    INCOMPLETE_SCREENING_STATUSES.has(submission.screeningStatus) ||
    INCOMPLETE_SUBMISSION_STATUSES.has(submission.status)
  );
}

function hasManualAdvancementDecision(submission) {
  if (!submission) return false;
  if (
    MANUAL_ADVANCEMENT_STATUSES.has(submission.manualDecision?.status) &&
    submission.manualDecision.status === submission.status
  ) {
    return true;
  }
  // Winners can only be assigned manually by organizers.
  return submission.status === "winner";
}

function getLatestValidJudgeOverride(submission) {
  if (!Array.isArray(submission?.judgeOverrides)) return null;

  let latest = null;
  let latestTime = -Infinity;

  for (const entry of submission.judgeOverrides) {
    if (!entry || !isValidScoreNumber(entry.finalScore)) continue;
    const overriddenAt = toValidDate(entry.overriddenAt);
    if (!overriddenAt) continue;

    const ts = overriddenAt.getTime();
    if (ts >= latestTime) {
      latest = {
        finalScore: entry.finalScore,
        overriddenAt,
      };
      latestTime = ts;
    }
  }

  return latest;
}

/**
 * Resolves the effective score for a single submission:
 * - Never uses stale AI scores from incomplete or failed screenings.
 * - Uses isEligibleForAiShortlist() for AI score validity.
 * - Compares latest valid judgeOverrides.overriddenAt vs aiProcessedAt (>= wins for override).
 */
function resolveEffectiveScore(submission) {
  if (!submission) {
    return {
      valid: false,
      score: null,
      source: "none",
      timestamp: null,
      reason: "Submission is missing.",
    };
  }

  if (isSubmissionScreeningIncomplete(submission)) {
    return {
      valid: false,
      score: null,
      source: "none",
      timestamp: null,
      incomplete: true,
      reason: `Screening is currently ${submission.screeningStatus || submission.status}.`,
    };
  }

  // Normalize aiProcessedAt for isEligibleForAiShortlist if plain JSON date string was supplied.
  const normalizedSubmission =
    submission.aiProcessedAt && !(submission.aiProcessedAt instanceof Date)
      ? {
          ...submission,
          aiProcessedAt: toValidDate(submission.aiProcessedAt),
        }
      : submission;

  const hasValidAi =
    !INCOMPLETE_SUBMISSION_STATUSES.has(submission.status) &&
    isEligibleForAiShortlist(normalizedSubmission);
  const aiTimestamp = hasValidAi
    ? toValidDate(normalizedSubmission.aiProcessedAt)
    : null;

  const latestOverride = getLatestValidJudgeOverride(submission);

  if (hasValidAi && latestOverride) {
    if (latestOverride.overriddenAt.getTime() >= aiTimestamp.getTime()) {
      return {
        valid: true,
        score: latestOverride.finalScore,
        source: "manual_override",
        timestamp: latestOverride.overriddenAt,
        reason: null,
      };
    }

    return {
      valid: true,
      score: submission.aiScore,
      source: "ai",
      timestamp: aiTimestamp,
      reason: null,
    };
  }

  if (latestOverride) {
    return {
      valid: true,
      score: latestOverride.finalScore,
      source: "manual_override",
      timestamp: latestOverride.overriddenAt,
      reason: null,
    };
  }

  if (hasValidAi) {
    return {
      valid: true,
      score: submission.aiScore,
      source: "ai",
      timestamp: aiTimestamp,
      reason: null,
    };
  }

  if (submission.screeningStatus === "failed") {
    return {
      valid: false,
      score: null,
      source: "none",
      timestamp: null,
      reason:
        "AI screening failed and no valid manual score override exists.",
    };
  }

  if (
    submission.screeningStatus === "completed" &&
    !isValidScoreNumber(submission.aiScore)
  ) {
    return {
      valid: false,
      score: null,
      source: "none",
      timestamp: null,
      reason:
        "Recorded AI score is invalid and no valid manual score override exists.",
    };
  }

  return {
    valid: false,
    score: null,
    source: "none",
    timestamp: null,
    reason:
      "No completed AI screening score or valid manual score override is available.",
  };
}

function getPriorRoundSubmissionForParticipant(
  priorByRegistration,
  priorByParticipant,
  currentSubmission,
  priorRoundId
) {
  const regId = toIdString(currentSubmission.registration);
  const partId = toIdString(currentSubmission.participant);

  if (regId) {
    const byReg = priorByRegistration.get(`${priorRoundId}:${regId}`);
    if (byReg) return byReg;
  }

  if (partId) {
    const byPart = priorByParticipant.get(`${priorRoundId}:${partId}`) || null;
    if (
      byPart &&
      (!regId || !byPart.registration || toIdString(byPart.registration) === regId)
    ) {
      return byPart;
    }
  }

  return null;
}

function computeDecisionFingerprint({
  roundId,
  roundOrder,
  scoringMode,
  threshold,
  applicableRoundIds,
  decisions,
}) {
  const canonical = {
    roundId,
    roundOrder,
    scoringMode,
    threshold,
    applicableRoundIds,
    decisions: [...decisions]
      .sort((a, b) => a.submissionId.localeCompare(b.submissionId))
      .map((d) => ({
        submissionId: d.submissionId,
        effectiveScore: d.effectiveScore,
        outcome: d.outcome,
        nextStatus: d.nextStatus,
        nextShortlistStatus: d.nextShortlistStatus,
        scoreSource: d.scoreSource,
        manualOverridePreserved: d.manualOverridePreserved,
        reason: d.reason,
        roundScores: d.roundScores.map((rs) => ({
          roundId: rs.roundId,
          roundOrder: rs.roundOrder,
          score: rs.score,
          scoreSource: rs.scoreSource,
        })),
      })),
  };

  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

/**
 * Pure planner for round scoring & advancement decisions.
 */
function evaluateRoundProgression({
  round,
  allRounds = [],
  currentRoundSubmissions = [],
  priorRoundSubmissions = [],
  now = new Date(),
}) {
  if (!round) {
    return {
      blocked: true,
      statusCode: 404,
      conflictReason: "Round not found.",
    };
  }

  if (!ALLOWED_ADVANCE_ROUND_STATUSES.has(round.status)) {
    return {
      blocked: true,
      statusCode: 409,
      conflictReason: `Round '${round.name || round._id}' cannot be advanced while status is '${round.status}'. Round must be active or completed.`,
    };
  }

  const scoringMode = round.scoringMode || "elimination";
  if (!["elimination", "accumulative"].includes(scoringMode)) {
    return {
      blocked: true,
      statusCode: 400,
      conflictReason: `Unsupported scoringMode '${scoringMode}'.`,
    };
  }

  const threshold =
    round.autoAdvanceThreshold === undefined || round.autoAdvanceThreshold === null
      ? 75
      : round.autoAdvanceThreshold;
  if (!isValidScoreNumber(threshold)) {
    return {
      blocked: true,
      statusCode: 400,
      conflictReason:
        "Round autoAdvanceThreshold must be a finite number between 0 and 100.",
    };
  }

  const roundId = toIdString(round._id);
  if (typeof round.order !== "number" || !Number.isFinite(round.order)) {
    return {
      blocked: true,
      statusCode: 400,
      conflictReason: "Round order must be a valid finite number.",
    };
  }
  const currentOrder = Number(round.order);

  const nonCancelledRounds = (allRounds.length > 0 ? allRounds : [round]).filter(
    (r) => r && r.status !== "cancelled"
  );

  if (scoringMode === "accumulative") {
    const seenOrders = new Set();
    for (const r of nonCancelledRounds) {
      if (typeof r.order !== "number" || !Number.isFinite(r.order)) {
        return {
          blocked: true,
          statusCode: 409,
          conflictReason:
            "Ambiguous round ordering detected: round order must be finite for accumulative progression.",
        };
      }
      if (r.order <= currentOrder) {
        if (seenOrders.has(r.order)) {
          return {
            blocked: true,
            statusCode: 409,
            conflictReason: `Duplicate round order ${r.order} detected for event; resolve round ordering before accumulative advancement.`,
          };
        }
        seenOrders.add(r.order);
      }
    }
  }

  const sortedAllRounds = [...nonCancelledRounds].sort(
    (a, b) => Number(a.order) - Number(b.order)
  );

  const applicablePriorRounds =
    scoringMode === "accumulative"
      ? sortedAllRounds.filter(
          (r) => toIdString(r._id) !== roundId && Number(r.order) < currentOrder
        )
      : [];

  const priorByRegistration = new Map();
  const priorByParticipant = new Map();

  for (const priorSub of priorRoundSubmissions) {
    const priorRoundId = toIdString(priorSub?.round);
    if (!priorRoundId) continue;
    const regId = toIdString(priorSub.registration);
    const partId = toIdString(priorSub.participant);
    if (regId) priorByRegistration.set(`${priorRoundId}:${regId}`, priorSub);
    if (partId) priorByParticipant.set(`${priorRoundId}:${partId}`, priorSub);
  }

  // Evaluation completeness check across current round and relevant prior rounds.
  const incompleteSubmissionIds = [];
  for (const sub of currentRoundSubmissions) {
    if (isSubmissionScreeningIncomplete(sub)) {
      incompleteSubmissionIds.push(toIdString(sub._id));
      continue;
    }

    if (scoringMode === "accumulative") {
      for (const priorRound of applicablePriorRounds) {
        const priorRoundId = toIdString(priorRound._id);
        const priorSub = getPriorRoundSubmissionForParticipant(
          priorByRegistration,
          priorByParticipant,
          sub,
          priorRoundId
        );
        if (priorSub && isSubmissionScreeningIncomplete(priorSub)) {
          incompleteSubmissionIds.push(toIdString(priorSub._id));
        }
      }
    }
  }

  if (incompleteSubmissionIds.length > 0) {
    return {
      blocked: true,
      statusCode: 409,
      blockingSubmissionIds: [...new Set(incompleteSubmissionIds)],
      conflictReason:
        "Cannot advance round while relevant AI screenings are queued or processing.",
    };
  }

  const decisions = [];
  let qualifiedCount = 0;
  let eliminatedCount = 0;
  let skippedCount = 0;
  let preservedOverrideCount = 0;
  let updatedCount = 0;

  const sortedSubmissions = [...currentRoundSubmissions].sort((a, b) =>
    toIdString(a._id).localeCompare(toIdString(b._id))
  );

  for (const sub of sortedSubmissions) {
    const submissionId = toIdString(sub._id);
    const participantId = toIdString(sub.participant);
    const registrationId = toIdString(sub.registration);
    const previousStatus = sub.status || null;
    const previousShortlistStatus = sub.shortlistStatus || "pending";

    // Resolve current and prior round scores for audit visibility regardless of override.
    const currentScoreRes = resolveEffectiveScore(sub);
    const roundScores = [];
    if (scoringMode === "accumulative") {
      for (const priorRound of applicablePriorRounds) {
        const priorRoundId = toIdString(priorRound._id);
        const priorSub = getPriorRoundSubmissionForParticipant(
          priorByRegistration,
          priorByParticipant,
          sub,
          priorRoundId
        );
        const priorScoreRes = priorSub ? resolveEffectiveScore(priorSub) : null;
        roundScores.push({
          roundId: priorRoundId,
          roundOrder: Number(priorRound.order),
          priorSub,
          score: priorScoreRes?.valid ? priorScoreRes.score : null,
          scoreSource: priorScoreRes?.valid ? priorScoreRes.source : "none",
          missingSubmission: !priorSub,
          invalidReason: priorScoreRes && !priorScoreRes.valid ? priorScoreRes.reason : null,
        });
      }
    }
    roundScores.push({
      roundId,
      roundOrder: currentOrder,
      priorSub: null,
      score: currentScoreRes.valid ? currentScoreRes.score : null,
      scoreSource: currentScoreRes.valid ? currentScoreRes.source : "none",
      missingSubmission: false,
      invalidReason: currentScoreRes.valid ? null : currentScoreRes.reason,
    });

    // 1. Preserve manual advancement decisions regardless of automatic scores.
    if (hasManualAdvancementDecision(sub)) {
      const manualStatus = sub.manualDecision?.status || sub.status;
      preservedOverrideCount += 1;
      decisions.push({
        submissionId,
        participantId,
        registrationId,
        effectiveScore: currentScoreRes.valid ? currentScoreRes.score : null,
        scoringMode,
        threshold,
        outcome: "preserved_override",
        reason: `Preserved manual organizer decision ('${manualStatus}').`,
        scoreSource: currentScoreRes.valid ? currentScoreRes.source : "none",
        scoreTimestamp: currentScoreRes.timestamp,
        roundScores: roundScores.map(({ roundId: rid, roundOrder, score, scoreSource }) => ({
          roundId: rid,
          roundOrder,
          score,
          scoreSource,
        })),
        previousStatus,
        nextStatus: previousStatus,
        nextShortlistStatus: previousShortlistStatus,
        manualOverridePreserved: true,
        changed: false,
        lostShortlist: false,
        decidedAt: now,
      });
      continue;
    }

    // 2. In accumulative mode, respect prior-round rejection unless manually authorized.
    if (scoringMode === "accumulative") {
      const rejectedPrior = roundScores.find(
        (rs) =>
          rs.priorSub &&
          (rs.priorSub.status === "rejected" ||
            rs.priorSub.shortlistStatus === "rejected")
      );

      if (rejectedPrior) {
        skippedCount += 1;
        const transition = isSubmissionShortlisted(sub)
          ? applySubmissionStatusTransition({ ...sub }, "screened")
          : { lostShortlist: false };
        const nextStatus = isSubmissionShortlisted(sub)
          ? "screened"
          : previousStatus;
        const nextShortlistStatus = isSubmissionShortlisted(sub)
          ? "pending"
          : previousShortlistStatus;
        const changed =
          nextStatus !== previousStatus ||
          nextShortlistStatus !== previousShortlistStatus;
        if (changed) updatedCount += 1;

        decisions.push({
          submissionId,
          participantId,
          registrationId,
          effectiveScore: null,
          scoringMode,
          threshold,
          outcome: "skipped",
          reason: `Participant was rejected in prior round order ${rejectedPrior.roundOrder} without an explicit manual organizer override.`,
          scoreSource: "none",
          scoreTimestamp: null,
          roundScores: roundScores.map(({ roundId: rid, roundOrder, score, scoreSource }) => ({
            roundId: rid,
            roundOrder,
            score,
            scoreSource,
          })),
          previousStatus,
          nextStatus,
          nextShortlistStatus,
          manualOverridePreserved: false,
          changed,
          lostShortlist: transition.lostShortlist,
          decidedAt: now,
        });
        continue;
      }

      // Check completeness of required rounds up to currentRound.
      const missingOrInvalidPrior = roundScores.find(
        (rs) => rs.roundId !== roundId && rs.score === null
      );
      if (missingOrInvalidPrior || !currentScoreRes.valid) {
        skippedCount += 1;
        const reason = missingOrInvalidPrior
          ? missingOrInvalidPrior.missingSubmission
            ? `Missing required submission in prior round order ${missingOrInvalidPrior.roundOrder}.`
            : `Missing valid score in prior round order ${missingOrInvalidPrior.roundOrder}: ${missingOrInvalidPrior.invalidReason}`
          : currentScoreRes.reason;

        const transition = isSubmissionShortlisted(sub)
          ? applySubmissionStatusTransition({ ...sub }, "screened")
          : { lostShortlist: false };
        const nextStatus = isSubmissionShortlisted(sub)
          ? "screened"
          : previousStatus;
        const nextShortlistStatus = isSubmissionShortlisted(sub)
          ? "pending"
          : previousShortlistStatus;
        const changed =
          nextStatus !== previousStatus ||
          nextShortlistStatus !== previousShortlistStatus;
        if (changed) updatedCount += 1;

        decisions.push({
          submissionId,
          participantId,
          registrationId,
          effectiveScore: null,
          scoringMode,
          threshold,
          outcome: "skipped",
          reason,
          scoreSource: "none",
          scoreTimestamp: null,
          roundScores: roundScores.map(({ roundId: rid, roundOrder, score, scoreSource }) => ({
            roundId: rid,
            roundOrder,
            score,
            scoreSource,
          })),
          previousStatus,
          nextStatus,
          nextShortlistStatus,
          manualOverridePreserved: false,
          changed,
          lostShortlist: transition.lostShortlist,
          decidedAt: now,
        });
        continue;
      }

      const sum = roundScores.reduce((acc, rs) => acc + rs.score, 0);
      const effectiveScore = sum / roundScores.length;
      const qualified = effectiveScore >= threshold;
      const outcome = qualified ? "qualified" : "eliminated";
      const nextStatus = qualified ? "shortlisted" : "rejected";

      const transition = applySubmissionStatusTransition(
        { status: previousStatus, shortlistStatus: previousShortlistStatus },
        nextStatus
      );
      const changed =
        nextStatus !== previousStatus || nextStatus !== previousShortlistStatus;

      if (qualified) qualifiedCount += 1;
      else eliminatedCount += 1;
      if (changed) updatedCount += 1;

      decisions.push({
        submissionId,
        participantId,
        registrationId,
        effectiveScore,
        scoringMode,
        threshold,
        outcome,
        reason: qualified
          ? `Accumulative mean score ${effectiveScore} across ${roundScores.length} applicable round(s) meets threshold ${threshold}.`
          : `Accumulative mean score ${effectiveScore} across ${roundScores.length} applicable round(s) is below threshold ${threshold}.`,
        scoreSource: "accumulative_mean",
        scoreTimestamp: currentScoreRes.timestamp,
        roundScores: roundScores.map(({ roundId: rid, roundOrder, score, scoreSource }) => ({
          roundId: rid,
          roundOrder,
          score,
          scoreSource,
        })),
        previousStatus,
        nextStatus,
        nextShortlistStatus: nextStatus,
        manualOverridePreserved: false,
        changed,
        lostShortlist: transition.lostShortlist,
        decidedAt: now,
      });
      continue;
    }

    // 3. Elimination mode: evaluate current round independently.
    if (!currentScoreRes.valid) {
      skippedCount += 1;
      const transition = isSubmissionShortlisted(sub)
        ? applySubmissionStatusTransition({ ...sub }, "screened")
        : { lostShortlist: false };
      const nextStatus = isSubmissionShortlisted(sub)
        ? "screened"
        : previousStatus;
      const nextShortlistStatus = isSubmissionShortlisted(sub)
        ? "pending"
        : previousShortlistStatus;
      const changed =
        nextStatus !== previousStatus ||
        nextShortlistStatus !== previousShortlistStatus;
      if (changed) updatedCount += 1;

      decisions.push({
        submissionId,
        participantId,
        registrationId,
        effectiveScore: null,
        scoringMode,
        threshold,
        outcome: "skipped",
        reason: currentScoreRes.reason,
        scoreSource: "none",
        scoreTimestamp: null,
        roundScores: roundScores.map(({ roundId: rid, roundOrder, score, scoreSource }) => ({
          roundId: rid,
          roundOrder,
          score,
          scoreSource,
        })),
        previousStatus,
        nextStatus,
        nextShortlistStatus,
        manualOverridePreserved: false,
        changed,
        lostShortlist: transition.lostShortlist,
        decidedAt: now,
      });
      continue;
    }

    const effectiveScore = currentScoreRes.score;
    const qualified = effectiveScore >= threshold;
    const outcome = qualified ? "qualified" : "eliminated";
    const nextStatus = qualified ? "shortlisted" : "rejected";
    const transition = applySubmissionStatusTransition(
      { status: previousStatus, shortlistStatus: previousShortlistStatus },
      nextStatus
    );
    const changed =
      nextStatus !== previousStatus || nextStatus !== previousShortlistStatus;

    if (qualified) qualifiedCount += 1;
    else eliminatedCount += 1;
    if (changed) updatedCount += 1;

    decisions.push({
      submissionId,
      participantId,
      registrationId,
      effectiveScore,
      scoringMode,
      threshold,
      outcome,
      reason: qualified
        ? `Round score ${effectiveScore} (${currentScoreRes.source}) meets threshold ${threshold}.`
        : `Round score ${effectiveScore} (${currentScoreRes.source}) is below threshold ${threshold}.`,
      scoreSource: currentScoreRes.source,
      scoreTimestamp: currentScoreRes.timestamp,
      roundScores: roundScores.map(({ roundId: rid, roundOrder, score, scoreSource }) => ({
        roundId: rid,
        roundOrder,
        score,
        scoreSource,
      })),
      previousStatus,
      nextStatus,
      nextShortlistStatus: nextStatus,
      manualOverridePreserved: false,
      changed,
      lostShortlist: transition.lostShortlist,
      decidedAt: now,
    });
  }

  const applicableRoundIds = [
    ...applicablePriorRounds.map((r) => toIdString(r._id)),
    roundId,
  ];
  const fingerprint = computeDecisionFingerprint({
    roundId,
    roundOrder: currentOrder,
    scoringMode,
    threshold,
    applicableRoundIds,
    decisions,
  });

  return {
    blocked: false,
    roundId,
    roundOrder: currentOrder,
    scoringMode,
    threshold,
    summary: {
      totalSubmissions: currentRoundSubmissions.length,
      qualifiedCount,
      eliminatedCount,
      skippedCount,
      preservedOverrideCount,
      updatedCount,
    },
    decisions,
    fingerprint,
  };
}

module.exports = {
  ALLOWED_ADVANCE_ROUND_STATUSES,
  INCOMPLETE_SCREENING_STATUSES,
  INCOMPLETE_SUBMISSION_STATUSES,
  MANUAL_ADVANCEMENT_STATUSES,
  isSubmissionScreeningIncomplete,
  hasManualAdvancementDecision,
  getLatestValidJudgeOverride,
  resolveEffectiveScore,
  evaluateRoundProgression,
};
