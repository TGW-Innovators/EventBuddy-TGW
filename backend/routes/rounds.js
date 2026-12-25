const express = require("express");
const router = express.Router();
const Round = require("../models/Round");
const Event = require("../models/Event");
const { protect, authorize, optionalAuth } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { verifyEventAccess } = require("../socket");
const {
  ROUND_DATE_FIELDS,
  parseAndValidateRoundDates,
} = require("../utils/roundDates");
const {
  validateAndNormalizeRoundRubrics,
} = require("../utils/roundRubricValidation");

const MAX_AUTO_ORDER_ATTEMPTS = 5;
const ROUND_STATUSES = Round.schema.path("status").enumValues;

function isOmittedOrder(rawOrder) {
  return (
    rawOrder === undefined ||
    rawOrder === null ||
    (typeof rawOrder === "string" && rawOrder.trim() === "")
  );
}

function parseExplicitOrder(rawOrder) {
  if (typeof rawOrder === "number") {
    return Number.isFinite(rawOrder)
      ? { valid: true, value: rawOrder }
      : { valid: false };
  }

  if (typeof rawOrder === "string") {
    const trimmed = rawOrder.trim();
    if (trimmed === "") {
      return { valid: false };
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed)
      ? { valid: true, value: parsed }
      : { valid: false };
  }

  return { valid: false };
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
    ? latestRound.order + 1
    : 1;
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

      const { name, description, roundType, order, startDate, endDate, submissionDeadline, maxParticipants, isPublic, status, rubrics } = req.body;

      if (status !== undefined && !ROUND_STATUSES.includes(status)) {
        return next(
          new AppError(
            `Invalid round status. Allowed values: ${ROUND_STATUSES.join(", ")}.`,
            400
          )
        );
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
            new AppError("Round order must be a valid finite number.", 400)
          );
        }
        explicitOrderValue = parsedOrder.value;
      }

      if (req.body.schedulePaused !== undefined && typeof req.body.schedulePaused !== "boolean") {
        return next(new AppError("schedulePaused must be a boolean.", 400));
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
        maxParticipants,
        isPublic: isPublic !== undefined ? isPublic : true,
      };

      // Omitted status keeps the model default ("upcoming").
      if (status !== undefined) {
        roundData.status = status;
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

      const allowed = [
        "name",
        "description",
        "roundType",
        "order",
        "status",
        "schedulePaused",
        "maxParticipants",
        "isPublic",
      ];

      for (const field of allowed) {
        if (req.body[field] === undefined) continue;

        if (field === "order") {
          const parsedOrder = parseExplicitOrder(req.body.order);
          if (!parsedOrder.valid) {
            return next(
              new AppError("Round order must be a valid finite number.", 400)
            );
          }
          round.order = parsedOrder.value;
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

      res.status(200).json({ success: true, round });
    } catch (err) {
      next(err);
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

      await round.deleteOne();
      res.status(200).json({ success: true, message: "Round deleted successfully." });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
