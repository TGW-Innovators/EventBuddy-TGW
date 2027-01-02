const crypto = require("crypto");
const express = require("express");
const router = express.Router();
const Round = require("../models/Round");
const Event = require("../models/Event");
const Submission = require("../models/Submission");
const Registration = require("../models/Registration");
const RoundAdvancement = require("../models/RoundAdvancement");
const { protect, authorize, optionalAuth } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { verifyEventAccess } = require("../socket");
const {
  ROUND_DATE_FIELDS,
  parseAndValidateRoundDates,
} = require("../utils/roundDates");
const { parseRoundSubmissionRequirements } = require("../utils/roundRequirements");
const {
  validateAndNormalizeRoundRubrics,
} = require("../utils/roundRubricValidation");
const { evaluateRoundProgression } = require("../utils/roundProgression");
const { createNotification } = require("../utils/notificationService");

const MAX_AUTO_ORDER_ATTEMPTS = 5;
const ROUND_STATUSES = Round.schema.path("status").enumValues;
const ROUND_SCORING_MODES = Round.schema.path("scoringMode").enumValues;
const activeRoundAdvancements = new Set();
const DEFAULT_ADVANCEMENT_LEASE_MS = 60 * 1000;

function getAdvancementLeaseMs() {
  const configured = Number(process.env.ROUND_ADVANCEMENT_LEASE_MS);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_ADVANCEMENT_LEASE_MS;
}

function getAdvancementHeartbeatIntervalMs(leaseMs) {
  const configured = Number(process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS);
  if (Number.isFinite(configured) && configured > 0 && configured < leaseMs) {
    return configured;
  }
  return Math.max(10, Math.floor(leaseMs / 3));
}

function startAdvancementLeaseHeartbeat(claimId, leaseOwnerToken, leaseMs) {
  let activeRenewalPromise = null;
  let leaseLost = false;
  let stopped = false;
  const intervalMs = getAdvancementHeartbeatIntervalMs(leaseMs);

  const renewLease = async () => {
    if (stopped || leaseLost) {
      return false;
    }
    if (activeRenewalPromise) {
      return activeRenewalPromise;
    }

    activeRenewalPromise = (async () => {
      try {
        const now = new Date();
        const nextExpiresAt = new Date(now.getTime() + leaseMs);
        const renewed =
          typeof RoundAdvancement.findOneAndUpdate === "function"
            ? await RoundAdvancement.findOneAndUpdate(
                {
                  _id: claimId,
                  status: "in_progress",
                  leaseOwnerToken,
                },
                {
                  $set: {
                    leaseExpiresAt: nextExpiresAt,
                    lastHeartbeatAt: now,
                  },
                },
                { returnDocument: "after" }
              )
            : null;

        if (!renewed) {
          leaseLost = true;
          stopped = true;
          clearInterval(timer);
          return false;
        }

        return true;
      } catch (err) {
        console.error("Error renewing round advancement lease:", err);
        leaseLost = true;
        stopped = true;
        clearInterval(timer);
        return false;
      } finally {
        activeRenewalPromise = null;
      }
    })();

    return activeRenewalPromise;
  };

  const timer = setInterval(() => {
    void renewLease();
  }, intervalMs);

  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    hasLostLease: () => leaseLost,
    verifyOwnership: async () => {
      if (stopped || leaseLost) return false;
      if (activeRenewalPromise) {
        const prevOk = await activeRenewalPromise;
        if (!prevOk) return false;
      }
      return renewLease();
    },
  };
}

function isClaimExpired(claim, now, leaseMs) {
  if (!claim) return false;
  if (claim.leaseExpiresAt != null) {
    const expiresAtMs = new Date(claim.leaseExpiresAt).getTime();
    return Number.isFinite(expiresAtMs) && expiresAtMs <= now.getTime();
  }
  const createdAtMs = claim.createdAt ? new Date(claim.createdAt).getTime() : NaN;
  return Number.isFinite(createdAtMs) && createdAtMs < now.getTime() - leaseMs;
}

function isRoundAdvancementLockConflict(err) {
  const dupErr =
    err?.code === 11000
      ? err
      : err?.cause?.code === 11000
        ? err.cause
        : null;
  if (!dupErr) return false;
  if (dupErr.keyPattern && typeof dupErr.keyPattern === "object") {
    return Object.keys(dupErr.keyPattern).includes("round");
  }
  return Boolean(dupErr.message && /\bround(_1)?\b/i.test(dupErr.message));
}

function buildAdvancementResponse({
  advancementDoc,
  round,
  scoringMode,
  threshold,
  summary,
  decisions,
  actorId,
  executedAt,
  idempotentReplay,
}) {
  return {
    success: true,
    advancementId: String(advancementDoc._id),
    idempotentReplay,
    roundId: String(round._id),
    round: {
      _id: round._id,
      name: round.name,
      order: round.order,
      status: round.status,
      scoringMode,
      autoAdvanceThreshold: threshold,
    },
    scoringMode,
    threshold,
    totalSubmissions: summary.totalSubmissions,
    qualifiedCount: summary.qualifiedCount,
    eliminatedCount: summary.eliminatedCount,
    skippedCount: summary.skippedCount,
    preservedOverrideCount: summary.preservedOverrideCount,
    updatedCount: summary.updatedCount,
    actor: String(actorId),
    executedAt,
    decisions: decisions.map((d) => ({
      submissionId: String(d.submissionId || d.submission),
      participantId: String(d.participantId || d.participant),
      registrationId:
        d.registrationId || d.registration
          ? String(d.registrationId || d.registration)
          : null,
      effectiveScore: d.effectiveScore ?? null,
      scoringMode: d.scoringMode,
      threshold: d.threshold,
      outcome: d.outcome,
      reason: d.reason,
      scoreSource: d.scoreSource,
      scoreTimestamp: d.scoreTimestamp || null,
      roundScores: (d.roundScores || []).map((rs) => ({
        roundId: String(rs.roundId || rs.round),
        roundOrder: rs.roundOrder,
        score: rs.score ?? null,
        scoreSource: rs.scoreSource || "none",
      })),
      previousStatus: d.previousStatus ?? null,
      nextStatus: d.nextStatus ?? null,
      manualOverridePreserved: Boolean(d.manualOverridePreserved),
      decidedAt: d.decidedAt,
    })),
  };
}

function isOmittedOrder(rawOrder) {
  return (
    rawOrder === undefined ||
    rawOrder === null ||
    (typeof rawOrder === "string" && rawOrder.trim() === "")
  );
}

function parseExplicitOrder(rawOrder) {
  const value = typeof rawOrder === "string" ? Number(rawOrder.trim()) : rawOrder;
  return Number.isSafeInteger(value) && value > 0
    ? { valid: true, value }
    : { valid: false };
}

function parseMaxParticipants(rawValue) {
  if (rawValue === null) {
    return { valid: true, value: null };
  }

  if (typeof rawValue === "string") {
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      return { valid: true, value: null };
    }
    if (!/^\d+$/.test(trimmed)) {
      return { valid: false };
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0
      ? { valid: true, value: parsed === 0 ? 0 : parsed }
      : { valid: false };
  }

  if (typeof rawValue === "number") {
    if (!Number.isSafeInteger(rawValue) || rawValue < 0) {
      return { valid: false };
    }
    return { valid: true, value: rawValue === 0 ? 0 : rawValue };
  }

  return { valid: false };
}

function parseAutoAdvanceThreshold(rawThreshold) {
  let parsed;

  if (typeof rawThreshold === "number") {
    parsed = rawThreshold;
  } else if (typeof rawThreshold === "string") {
    const trimmed = rawThreshold.trim();
    if (trimmed === "") {
      return { valid: false };
    }
    parsed = Number(trimmed);
  } else {
    return { valid: false };
  }

  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return { valid: false };
  }

  return { valid: true, value: parsed === 0 ? 0 : parsed };
}

function isRoundOrderDuplicateError(err) {
  const dupErr =
    err?.code === 11000
      ? err
      : err?.cause?.code === 11000
        ? err.cause
        : null;

  if (!dupErr) {
    return false;
  }

  if (dupErr.keyPattern && typeof dupErr.keyPattern === "object") {
    const keys = Object.keys(dupErr.keyPattern);
    if (keys.length > 0) {
      return (
        keys.length === 2 &&
        Object.prototype.hasOwnProperty.call(dupErr.keyPattern, "event") &&
        Object.prototype.hasOwnProperty.call(dupErr.keyPattern, "order")
      );
    }
  }

  if (dupErr.keyValue && typeof dupErr.keyValue === "object") {
    const keys = Object.keys(dupErr.keyValue);
    if (keys.length > 0) {
      return (
        keys.length === 2 &&
        Object.prototype.hasOwnProperty.call(dupErr.keyValue, "event") &&
        Object.prototype.hasOwnProperty.call(dupErr.keyValue, "order")
      );
    }
  }

  if (typeof dupErr.index === "string" && dupErr.index.trim() !== "") {
    return dupErr.index === "event_1_order_1";
  }

  if (typeof dupErr.message === "string") {
    return /\bevent_1_order_1\b/.test(dupErr.message);
  }

  return false;
}

async function getNextAutomaticOrder(eventId) {
  const latestRound = await Round.findOne({ event: eventId })
    .sort({ order: -1 })
    .select("order")
    .lean();

  return typeof latestRound?.order === "number" &&
    Number.isFinite(latestRound.order)
    ? Math.max(1, Math.floor(latestRound.order) + 1) // older data may hold 0 or 1.5
    : 1;
}

// Clients refetch through the authorized API, so the payload carries no round data.
function notifyRoundsChanged(eventId) {
  try {
    const { getIO } = require("../socket");
    getIO()?.to(`event_${eventId}`).emit("rounds_updated", { eventId: String(eventId) });
  } catch (err) {
    console.error("Socket emit rounds_updated error:", err);
  }
}

async function notifyRegisteredUsersAboutRound(eventId, round, action) {
  try {
    const registrations = await Registration.find({
      event: eventId,
      status: "registered",
    }).select("participant teamMembers").lean();
    const recipients = new Set();
    for (const registration of registrations) {
      if (registration.participant) recipients.add(String(registration.participant));
      for (const member of registration.teamMembers || []) {
        if (member?.status === "accepted" && member?.user) {
          recipients.add(String(member.user));
        }
      }
    }
    await Promise.all(Array.from(recipients).map((recipient) =>
      createNotification({
        recipient,
        type: "round_updated",
        text: `Round "${round.name}" was ${action}.`,
        resource: { kind: "round", id: round._id },
        dedupeKey: `round:${round._id}:${action}:${round.updatedAt || Date.now()}`,
      })
    ));
  } catch (error) {
    console.error("Round notification delivery failed:", error.message);
  }
}

// @route   GET /api/rounds/event/:eventId
// @desc    Get rounds for an event, enforcing event visibility/status policy and round isPublic access control
router.get("/event/:eventId", optionalAuth, async (req, res, next) => {
  try {
    const rawEventId = req.params.eventId;
    const eventId = typeof rawEventId === "string" ? rawEventId.trim() : "";
    const access = await verifyEventAccess(eventId, req.user);

    if (!access.allowed) {
      if (access.reason === "Event not found.") {
        return next(new AppError("Event not found.", 404));
      }
      if (access.reason === "Event ID is required.") {
        return next(new AppError("Event ID is required.", 400));
      }
      if (!req.user && access.reason?.startsWith("Unauthorized")) {
        return next(new AppError(access.reason, 401));
      }
      return next(new AppError(access.reason, 403));
    }

    const canViewNonPublicRounds = ["admin", "organizer", "judge"].includes(
      access.role
    );
    const query = canViewNonPublicRounds
      ? { event: eventId }
      : { event: eventId, isPublic: { $ne: false } };

    const rawRounds = await Round.find(query).sort({ order: 1 });
    const rounds = Array.isArray(rawRounds)
      ? rawRounds.filter((r) => canViewNonPublicRounds || r.isPublic !== false)
      : [];

    res.status(200).json({ success: true, rounds });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/rounds/event/:eventId
// @desc    Create a new round for an event (Organizer only)
router.post(
  "/event/:eventId",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event) return next(new AppError("Event not found.", 404));
      if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to manage rounds for this event.", 403));
      }

      const {
        name,
        description,
        roundType,
        order,
        startDate,
        endDate,
        submissionDeadline,
        maxParticipants,
        isPublic,
        status,
        scoringMode,
        autoAdvanceThreshold,
        rubrics,
      } = req.body;

      if (status !== undefined && !ROUND_STATUSES.includes(status)) {
        return next(
          new AppError(
            `Invalid round status. Allowed values: ${ROUND_STATUSES.join(", ")}.`,
            400
          )
        );
      }

      if (scoringMode !== undefined && !ROUND_SCORING_MODES.includes(scoringMode)) {
        return next(
          new AppError(
            `Invalid scoringMode. Allowed values: ${ROUND_SCORING_MODES.join(", ")}.`,
            400
          )
        );
      }

      let parsedThreshold;
      if (autoAdvanceThreshold !== undefined) {
        const thresholdCheck = parseAutoAdvanceThreshold(autoAdvanceThreshold);
        if (!thresholdCheck.valid) {
          return next(
            new AppError(
              "autoAdvanceThreshold must be a finite number between 0 and 100.",
              400
            )
          );
        }
        parsedThreshold = thresholdCheck.value;
      }

      const dateCheck = parseAndValidateRoundDates({
        startDate,
        endDate,
        submissionDeadline,
      });
      if (dateCheck.error) {
        return next(new AppError(dateCheck.error, 400));
      }

      const hasExplicitOrder = !isOmittedOrder(order);
      let explicitOrderValue;

      if (hasExplicitOrder) {
        const parsedOrder = parseExplicitOrder(order);
        if (!parsedOrder.valid) {
          return next(
            new AppError("Round order must be a positive integer.", 400)
          );
        }
        explicitOrderValue = parsedOrder.value;
      }

      if (req.body.schedulePaused !== undefined && typeof req.body.schedulePaused !== "boolean") {
        return next(new AppError("schedulePaused must be a boolean.", 400));
      }

      let parsedMaxParticipants;
      if (maxParticipants !== undefined) {
        const maxParticipantsCheck = parseMaxParticipants(maxParticipants);
        if (!maxParticipantsCheck.valid) {
          return next(
            new AppError(
              "maxParticipants must be a non-negative whole number, or null for unlimited capacity.",
              400
            )
          );
        }
        parsedMaxParticipants = maxParticipantsCheck.value;
      }

      const reqCheck = parseRoundSubmissionRequirements(req.body.submissionRequirements);
      if (reqCheck.error) {
        return next(new AppError(reqCheck.error, 400));
      }

      let normalizedRubrics;
      if (rubrics !== undefined) {
        const rubricCheck = validateAndNormalizeRoundRubrics(rubrics);
        if (!rubricCheck.valid) {
          return next(
            new AppError(
              rubricCheck.errors[0].message,
              400,
              rubricCheck.errors
            )
          );
        }
        normalizedRubrics = rubricCheck.value;
      }

      const roundData = {
        event: req.params.eventId,
        name,
        description,
        schedulePaused: req.body.schedulePaused ?? false,
        roundType: roundType || "online",
        startDate: dateCheck.dates.startDate,
        endDate: dateCheck.dates.endDate,
        submissionDeadline: dateCheck.dates.submissionDeadline,
        maxParticipants:
          parsedMaxParticipants !== undefined ? parsedMaxParticipants : undefined,
        isPublic: isPublic !== undefined ? isPublic : true,
        submissionRequirements: reqCheck.value,
      };

      // Omitted status, scoringMode, and autoAdvanceThreshold keep model defaults.
      if (status !== undefined) {
        roundData.status = status;
      }
      if (scoringMode !== undefined) {
        roundData.scoringMode = scoringMode;
      }
      if (parsedThreshold !== undefined) {
        roundData.autoAdvanceThreshold = parsedThreshold;
      }

      // Only attach rubrics when explicitly provided so omitted POST requests keep
      // the payload shape expected by existing route mocks and schema defaults.
      if (rubrics !== undefined) {
        roundData.rubrics = normalizedRubrics;
      }

      for (let attempt = 0; attempt < MAX_AUTO_ORDER_ATTEMPTS; attempt++) {
        roundData.order = hasExplicitOrder
          ? explicitOrderValue
          : await getNextAutomaticOrder(req.params.eventId);

        try {
          const round = await Round.create(roundData);
          await notifyRegisteredUsersAboutRound(event._id, round, "created");
          notifyRoundsChanged(event._id);
          return res.status(201).json({ success: true, round });
        } catch (err) {
          if (!isRoundOrderDuplicateError(err)) {
            throw err;
          }

          if (hasExplicitOrder) {
            return next(
              new AppError(
                `A round with order ${explicitOrderValue} already exists for this event.`,
                409
              )
            );
          }

          if (attempt === MAX_AUTO_ORDER_ATTEMPTS - 1) {
            return next(
              new AppError(
                "Could not assign a unique round order due to concurrent round creation. Please try again.",
                409
              )
            );
          }
        }
      }
    } catch (err) {
      next(err);
    }
  }
);

// @route   PUT /api/rounds/:roundId
// @desc    Update a round (Organizer only)
router.put(
  "/:roundId",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const round = await Round.findById(req.params.roundId).populate("event", "organizer");
      if (!round) return next(new AppError("Round not found.", 404));
      if (!round.event) return next(new AppError("Event not found.", 404));
      if (req.user.role !== "admin" && round.event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to update this round.", 403));
      }



      const dateCheck = parseAndValidateRoundDates(req.body, round);
      if (dateCheck.error) {
        return next(new AppError(dateCheck.error, 400));
      }

      if (req.body.schedulePaused !== undefined && typeof req.body.schedulePaused !== "boolean") {
        return next(new AppError("schedulePaused must be a boolean.", 400));
      }

      const existingReqs =
        round.submissionRequirements && typeof round.submissionRequirements.toObject === "function"
          ? round.submissionRequirements.toObject()
          : round.submissionRequirements;
      const reqCheck = parseRoundSubmissionRequirements(req.body.submissionRequirements, {
        base: existingReqs || undefined,
        omitIfUndefined: true,
      });
      if (reqCheck.error) {
        return next(new AppError(reqCheck.error, 400));
      }
      if (reqCheck.value !== undefined) {
        round.submissionRequirements = reqCheck.value;
      }

      let normalizedRubrics;
      if (req.body.rubrics !== undefined) {
        const rubricCheck = validateAndNormalizeRoundRubrics(req.body.rubrics);
        if (!rubricCheck.valid) {
          return next(
            new AppError(
              rubricCheck.errors[0].message,
              400,
              rubricCheck.errors
            )
          );
        }
        normalizedRubrics = rubricCheck.value;
      }

      if (
        req.body.scoringMode !== undefined &&
        !ROUND_SCORING_MODES.includes(req.body.scoringMode)
      ) {
        return next(
          new AppError(
            `Invalid scoringMode. Allowed values: ${ROUND_SCORING_MODES.join(", ")}.`,
            400
          )
        );
      }

      let parsedThreshold;
      if (req.body.autoAdvanceThreshold !== undefined) {
        const thresholdCheck = parseAutoAdvanceThreshold(
          req.body.autoAdvanceThreshold
        );
        if (!thresholdCheck.valid) {
          return next(
            new AppError(
              "autoAdvanceThreshold must be a finite number between 0 and 100.",
              400
            )
          );
        }
        parsedThreshold = thresholdCheck.value;
      }

      let parsedMaxParticipants;
      if (req.body.maxParticipants !== undefined) {
        const maxParticipantsCheck = parseMaxParticipants(
          req.body.maxParticipants
        );
        if (!maxParticipantsCheck.valid) {
          return next(
            new AppError(
              "maxParticipants must be a non-negative whole number, or null for unlimited capacity.",
              400
            )
          );
        }
        parsedMaxParticipants = maxParticipantsCheck.value;
      }

      const allowed = [
        "name",
        "description",
        "roundType",
        "order",
        "status",
        "schedulePaused",
        "maxParticipants",
        "isPublic",
        "scoringMode",
        "autoAdvanceThreshold",
      ];

      for (const field of allowed) {
        if (req.body[field] === undefined) continue;

        if (field === "order") {
          const parsedOrder = parseExplicitOrder(req.body.order);
          if (!parsedOrder.valid) {
            return next(
              new AppError("Round order must be a positive integer.", 400)
            );
          }
          round.order = parsedOrder.value;
          continue;
        }

        if (field === "autoAdvanceThreshold") {
          round.autoAdvanceThreshold = parsedThreshold;
          continue;
        }

        if (field === "maxParticipants") {
          round.maxParticipants = parsedMaxParticipants;
          continue;
        }

        round[field] = req.body[field];
      }

      ROUND_DATE_FIELDS.forEach((field) => {
        if (req.body[field] !== undefined) {
          round[field] = dateCheck.dates[field];
        }
      });

      if (req.body.rubrics !== undefined) {
        round.rubrics = normalizedRubrics;
      }


      try {
        await round.save();
        await notifyRegisteredUsersAboutRound(round.event._id || round.event, round, "updated");
      } catch (err) {
        if (isRoundOrderDuplicateError(err)) {
          return next(
            new AppError(
              `A round with order ${round.order} already exists for this event.`,
              409
            )
          );
        }
        throw err;
      }

      notifyRoundsChanged(round.event._id);
      res.status(200).json({ success: true, round });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/rounds/:roundId/advance
// @desc    Evaluate and apply threshold/mode-based round progression (Organizer/Admin only)
router.post(
  "/:roundId/advance",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    const roundKey = String(req.params.roundId);
    let inProcessLockHeld = false;
    let claimDoc = null;
    let leaseOwnerToken = null;
    let leaseHandle = null;
    let finalizedClaim = false;
    let writesAttempted = false;

    const handleRequestClose = () => {
      if (!res.writableFinished && leaseHandle) {
        leaseHandle.stop();
      }
    };
    res.on("close", handleRequestClose);

    try {
      const round = await Round.findById(req.params.roundId).populate(
        "event",
        "organizer"
      );
      if (!round) return next(new AppError("Round not found.", 404));
      if (!round.event) return next(new AppError("Event not found.", 404));

      const eventId = round.event._id || round.event;
      if (
        req.user.role !== "admin" &&
        round.event.organizer.toString() !== req.user._id.toString()
      ) {
        return next(
          new AppError(
            "Not authorized to advance submissions for this event.",
            403
          )
        );
      }

      if (!["active", "completed"].includes(round.status)) {
        return next(
          new AppError(
            `Round '${round.name || round._id}' cannot be advanced while status is '${round.status}'. Round must be active or completed.`,
            409
          )
        );
      }

      if (activeRoundAdvancements.has(roundKey)) {
        return next(
          new AppError(
            "Round advancement is already in progress for this round.",
            409
          )
        );
      }
      activeRoundAdvancements.add(roundKey);
      inProcessLockHeld = true;

      const scoringMode = round.scoringMode || "elimination";
      const threshold =
        round.autoAdvanceThreshold === undefined ||
        round.autoAdvanceThreshold === null
          ? 75
          : round.autoAdvanceThreshold;

      const leaseMs = getAdvancementLeaseMs();
      leaseOwnerToken = crypto.randomUUID();

      const buildClaimPayload = () => {
        const claimStartedAt = new Date();
        return {
          event: eventId,
          round: round._id,
          roundOrder: Number(round.order ?? 1),
          scoringMode,
          autoAdvanceThreshold: threshold,
          actor: req.user._id,
          status: "in_progress",
          leaseOwnerToken,
          leaseExpiresAt: new Date(claimStartedAt.getTime() + leaseMs),
          lastHeartbeatAt: claimStartedAt,
        };
      };

      try {
        claimDoc = await RoundAdvancement.create(buildClaimPayload());
      } catch (claimErr) {
        if (!isRoundAdvancementLockConflict(claimErr)) {
          throw claimErr;
        }

        // Inspect existing claim and only recover once its actual lease has expired.
        const recoveryNow = new Date();
        const existingClaim = await RoundAdvancement.findOne({
          round: round._id,
          status: "in_progress",
        });

        if (existingClaim) {
          if (!isClaimExpired(existingClaim, recoveryNow, leaseMs)) {
            return next(
              new AppError(
                "Round advancement is already in progress for this round.",
                409
              )
            );
          }

          const staleCutoff = new Date(recoveryNow.getTime() - leaseMs);
          const recoveryFilter = {
            _id: existingClaim._id,
            round: round._id,
            status: "in_progress",
            ...(existingClaim.leaseOwnerToken != null
              ? { leaseOwnerToken: existingClaim.leaseOwnerToken }
              : {}),
            ...(existingClaim.leaseExpiresAt != null
              ? { leaseExpiresAt: { $lt: new Date(recoveryNow.getTime() + 1) } }
              : { createdAt: { $lt: staleCutoff } }),
          };

          const recoveredStale =
            typeof RoundAdvancement.findOneAndUpdate === "function"
              ? await RoundAdvancement.findOneAndUpdate(
                  recoveryFilter,
                  { $set: { status: "failed" } },
                  { returnDocument: "after" }
                )
              : null;

          if (!recoveredStale) {
            return next(
              new AppError(
                "Round advancement is already in progress for this round.",
                409
              )
            );
          }
        }

        try {
          claimDoc = await RoundAdvancement.create(buildClaimPayload());
        } catch (retryErr) {
          if (isRoundAdvancementLockConflict(retryErr)) {
            return next(
              new AppError(
                "Round advancement is already in progress for this round.",
                409
              )
            );
          }
          throw retryErr;
        }
      }

      leaseHandle = startAdvancementLeaseHeartbeat(
        claimDoc._id,
        leaseOwnerToken,
        leaseMs
      );

      const currentRoundSubmissions = await Submission.find({
        event: eventId,
        round: round._id,
      });

      let allRounds = [round];
      let priorRoundSubmissions = [];

      if (scoringMode === "accumulative") {
        allRounds = await Round.find({ event: eventId }).sort({ order: 1 });
        const applicablePriorRoundIds = (Array.isArray(allRounds) ? allRounds : [])
          .filter(
            (r) =>
              r &&
              String(r._id) !== String(round._id) &&
              r.status !== "cancelled" &&
              Number(r.order) < Number(round.order)
          )
          .map((r) => r._id);

        if (
          applicablePriorRoundIds.length > 0 &&
          currentRoundSubmissions.length > 0
        ) {
          priorRoundSubmissions = await Submission.find({
            event: eventId,
            round: { $in: applicablePriorRoundIds },
          });
        }
      }

      const now = new Date();
      const plan = evaluateRoundProgression({
        round,
        allRounds,
        currentRoundSubmissions,
        priorRoundSubmissions,
        now,
      });

      if (plan.blocked) {
        const errors = Array.isArray(plan.blockingSubmissionIds)
          ? plan.blockingSubmissionIds.map((submissionId) => ({
              submissionId,
              message: "AI screening is queued or processing.",
            }))
          : undefined;
        return next(new AppError(plan.conflictReason, plan.statusCode || 409, errors));
      }

      const latestCompleted = await RoundAdvancement.findOne(
        { round: round._id, status: "completed" },
        null,
        { sort: { executedAt: -1, _id: -1 } }
      );

      if (
        latestCompleted &&
        latestCompleted.fingerprint === plan.fingerprint &&
        plan.summary.updatedCount === 0
      ) {
        if (!(await leaseHandle.verifyOwnership())) {
          return next(
            new AppError(
              "Round advancement lease was lost before completion. Please retry.",
              409
            )
          );
        }
        return res.status(200).json(
          buildAdvancementResponse({
            advancementDoc: latestCompleted,
            round,
            scoringMode: latestCompleted.scoringMode,
            threshold: latestCompleted.autoAdvanceThreshold,
            summary: latestCompleted.summary || plan.summary,
            decisions: latestCompleted.decisions || plan.decisions,
            actorId: latestCompleted.actor || req.user._id,
            executedAt: latestCompleted.executedAt || now,
            idempotentReplay: true,
          })
        );
      }

      // Re-verify ownership and round status/scoring config before mutating submissions.
      const ownsBeforeConfigCheck = await leaseHandle.verifyOwnership();
      if (!ownsBeforeConfigCheck) {
        return next(
          new AppError(
            "Round advancement lease was lost before completion. Please retry.",
            409
          )
        );
      }

      const latestRound = await Round.findById(req.params.roundId).select(
        "status scoringMode autoAdvanceThreshold"
      );
      if (
        !latestRound ||
        latestRound.status !== round.status ||
        (latestRound.scoringMode || "elimination") !== scoringMode ||
        (latestRound.autoAdvanceThreshold ?? 75) !== threshold
      ) {
        return next(
          new AppError(
            "Round status or scoring configuration changed during advancement. Please retry.",
            409
          )
        );
      }

      const qualifyIds = [];
      const eliminateIds = [];
      const demoteSkippedIds = [];
      const subById = new Map(
        currentRoundSubmissions.map((s) => [String(s._id), s])
      );
      const revokedOnEliminate = [];
      const revokedOnDemote = [];

      for (const decision of plan.decisions) {
        if (!decision.changed) continue;
        const targetSub = subById.get(decision.submissionId);
        if (!targetSub) continue;

        if (decision.nextStatus === "shortlisted") {
          qualifyIds.push(targetSub._id);
        } else if (decision.nextStatus === "rejected") {
          eliminateIds.push(targetSub._id);
          if (decision.lostShortlist) {
            revokedOnEliminate.push(targetSub);
          }
        } else if (decision.nextStatus === "screened") {
          demoteSkippedIds.push(targetSub._id);
          if (decision.lostShortlist) {
            revokedOnDemote.push(targetSub);
          }
        }
      }

      const revokeBatchShortlistAccess = async (demotedBatch) => {
        if (!demotedBatch || demotedBatch.length === 0) return;
        try {
          const { revokeShortlistAccessForRecord } = require("../socket");
          if (typeof revokeShortlistAccessForRecord === "function") {
            for (const demoted of demotedBatch) {
              await revokeShortlistAccessForRecord(demoted);
            }
          }
        } catch (revErr) {
          console.error(
            "Socket revocation error on round progression:",
            revErr
          );
        }
      };

      // Guard against concurrent re-screening or active manual status overrides mid-flight.
      const writeGuard = {
        event: eventId,
        round: round._id,
        status: { $nin: ["screening_pending", "screening", "winner"] },
        screeningStatus: { $nin: ["queued", "processing"] },
        $or: [
          { "manualDecision.status": { $nin: ["shortlisted", "rejected", "winner"] } },
          { status: { $nin: ["shortlisted", "rejected", "winner"] } },
        ],
      };

      const hasGuardMismatch = (writeRes, expectedCount) =>
        typeof writeRes?.matchedCount === "number" &&
        writeRes.matchedCount < expectedCount;

      if (qualifyIds.length > 0) {
        if (!(await leaseHandle.verifyOwnership())) {
          return next(
            new AppError(
              "Round advancement lease was lost before completion. Please retry.",
              409
            )
          );
        }
        writesAttempted = true;
        const qRes = await Submission.updateMany(
          { ...writeGuard, _id: { $in: qualifyIds } },
          { $set: { status: "shortlisted", shortlistStatus: "shortlisted" } }
        );
        if (hasGuardMismatch(qRes, qualifyIds.length)) {
          return next(
            new AppError(
              "Concurrent submission screening or manual status override occurred during advancement. Please retry.",
              409
            )
          );
        }
      }

      if (eliminateIds.length > 0) {
        if (!(await leaseHandle.verifyOwnership())) {
          return next(
            new AppError(
              "Round advancement lease was lost before completion. Please retry.",
              409
            )
          );
        }
        writesAttempted = true;
        const eRes = await Submission.updateMany(
          { ...writeGuard, _id: { $in: eliminateIds } },
          { $set: { status: "rejected", shortlistStatus: "rejected" } }
        );
        if (eRes?.matchedCount !== 0) {
          await revokeBatchShortlistAccess(revokedOnEliminate);
        }
        if (hasGuardMismatch(eRes, eliminateIds.length)) {
          return next(
            new AppError(
              "Concurrent submission screening or manual status override occurred during advancement. Please retry.",
              409
            )
          );
        }
      }

      if (demoteSkippedIds.length > 0) {
        if (!(await leaseHandle.verifyOwnership())) {
          return next(
            new AppError(
              "Round advancement lease was lost before completion. Please retry.",
              409
            )
          );
        }
        writesAttempted = true;
        const sRes = await Submission.updateMany(
          { ...writeGuard, _id: { $in: demoteSkippedIds } },
          { $set: { status: "screened", shortlistStatus: "pending" } }
        );
        if (sRes?.matchedCount !== 0) {
          await revokeBatchShortlistAccess(revokedOnDemote);
        }
        if (hasGuardMismatch(sRes, demoteSkippedIds.length)) {
          return next(
            new AppError(
              "Concurrent submission screening or manual status override occurred during advancement. Please retry.",
              409
            )
          );
        }
      }

      const persistedDecisions = plan.decisions.map((d) => ({
        submission: d.submissionId,
        participant: d.participantId,
        registration: d.registrationId || null,
        effectiveScore: d.effectiveScore,
        scoringMode: d.scoringMode,
        threshold: d.threshold,
        outcome: d.outcome,
        reason: d.reason,
        scoreSource: d.scoreSource,
        scoreTimestamp: d.scoreTimestamp,
        roundScores: d.roundScores.map((rs) => ({
          round: rs.roundId,
          roundOrder: rs.roundOrder,
          score: rs.score,
          scoreSource: rs.scoreSource,
        })),
        previousStatus: d.previousStatus,
        nextStatus: d.nextStatus,
        manualOverridePreserved: d.manualOverridePreserved,
        decidedAt: d.decidedAt,
      }));

      if (!(await leaseHandle.verifyOwnership())) {
        return next(
          new AppError(
            "Round advancement lease was lost before completion. Please retry.",
            409
          )
        );
      }

      const completedAudit =
        typeof RoundAdvancement.findOneAndUpdate === "function"
          ? await RoundAdvancement.findOneAndUpdate(
              {
                _id: claimDoc._id,
                status: "in_progress",
                leaseOwnerToken,
              },
              {
                $set: {
                  status: "completed",
                  roundOrder: plan.roundOrder,
                  scoringMode: plan.scoringMode,
                  autoAdvanceThreshold: plan.threshold,
                  fingerprint: plan.fingerprint,
                  summary: plan.summary,
                  decisions: persistedDecisions,
                  executedAt: now,
                },
              },
              { returnDocument: "after" }
            )
          : null;

      if (!completedAudit) {
        return next(
          new AppError(
            "Round advancement lease was lost before completion. Please retry.",
            409
          )
        );
      }
      finalizedClaim = true;

      return res.status(200).json(
        buildAdvancementResponse({
          advancementDoc: completedAudit,
          round,
          scoringMode: plan.scoringMode,
          threshold: plan.threshold,
          summary: plan.summary,
          decisions: plan.decisions,
          actorId: req.user._id,
          executedAt: now,
          idempotentReplay: false,
        })
      );
    } catch (err) {
      next(err);
    } finally {
      res.off?.("close", handleRequestClose);
      if (leaseHandle) {
        leaseHandle.stop();
      }
      if (claimDoc && !finalizedClaim) {
        try {
          if (writesAttempted && typeof RoundAdvancement.findOneAndUpdate === "function") {
            await RoundAdvancement.findOneAndUpdate(
              {
                _id: claimDoc._id,
                status: "in_progress",
                leaseOwnerToken,
              },
              { $set: { status: "failed" } },
              { returnDocument: "after" }
            );
          } else {
            await RoundAdvancement.deleteOne({
              _id: claimDoc._id,
              status: "in_progress",
              leaseOwnerToken,
            });
          }
        } catch (cleanupErr) {
          console.error(
            "Error cleaning up in-progress round advancement lock:",
            cleanupErr
          );
        }
      }
      if (inProcessLockHeld) {
        activeRoundAdvancements.delete(roundKey);
      }
    }
  }
);

// @route   DELETE /api/rounds/:roundId
// @desc    Delete a round (Organizer only)
router.delete(
  "/:roundId",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const round = await Round.findById(req.params.roundId).populate("event", "organizer");
      if (!round) return next(new AppError("Round not found.", 404));
      if (!round.event) return next(new AppError("Event not found.", 404));
      if (req.user.role !== "admin" && round.event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to delete this round.", 403));
      }

      const linkedSubmissions = await Submission.countDocuments({ round: round._id });
      if (linkedSubmissions > 0) {
        return next(
          new AppError(
            `Cannot delete round "${round.name || round._id}" because ${linkedSubmissions} submission(s) reference it.`,
            409
          )
        );
      }

      await round.deleteOne();
      await notifyRegisteredUsersAboutRound(round.event._id || round.event, round, "deleted");
      notifyRoundsChanged(round.event._id);
      res.status(200).json({ success: true, message: "Round deleted successfully." });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
