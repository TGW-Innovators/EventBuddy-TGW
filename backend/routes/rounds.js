const express = require("express");
const router = express.Router();
const Round = require("../models/Round");
const Event = require("../models/Event");
const { protect, authorize, optionalAuth } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { verifyEventAccess } = require("../socket");

const ROUND_DATE_FIELDS = ["startDate", "endDate", "submissionDeadline"];

/**
 * Parse and validate round date fields and their chronological ordering.
 * Empty strings and null clear optional dates; undefined preserves existing values.
 */
function parseStrictDate(raw) {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : new Date(raw.getTime());
  }
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoMatch =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(
      trimmed
    );
  if (!isoMatch) return null;

  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  if (isoMatch[4] !== undefined) {
    const hour = Number(isoMatch[4]);
    const minute = Number(isoMatch[5]);
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseAndValidateRoundDates(input, existing = null) {
  const parsed = {};

  for (const field of ROUND_DATE_FIELDS) {
    const raw = input[field];
    if (raw === undefined) {
      parsed[field] = existing ? existing[field] ?? null : null;
      continue;
    }
    if (raw === null || raw === "") {
      parsed[field] = null;
      continue;
    }
    const date = parseStrictDate(raw);
    if (!date) {
      return { error: `Invalid ${field}: must be a valid date.` };
    }
    parsed[field] = date;
  }

  if (parsed.startDate && parsed.endDate && parsed.startDate >= parsed.endDate) {
    return { error: "Round start date must be earlier than end date." };
  }

  if (
    parsed.submissionDeadline &&
    parsed.endDate &&
    parsed.submissionDeadline > parsed.endDate
  ) {
    return {
      error: "Submission deadline must be at or before the round end date.",
    };
  }

  return { dates: parsed };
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

      const { name, description, roundType, order, startDate, endDate, submissionDeadline, maxParticipants, isPublic } = req.body;

      const dateCheck = parseAndValidateRoundDates({
        startDate,
        endDate,
        submissionDeadline,
      });
      if (dateCheck.error) {
        return next(new AppError(dateCheck.error, 400));
      }

      // Auto-assign order if not provided
      const existingRoundCount = await Round.countDocuments({ event: req.params.eventId });
      const roundOrder = order || existingRoundCount + 1;

      const round = await Round.create({
        event: req.params.eventId,
        name,
        description,
        roundType: roundType || "online",
        order: roundOrder,
        startDate: dateCheck.dates.startDate,
        endDate: dateCheck.dates.endDate,
        submissionDeadline: dateCheck.dates.submissionDeadline,
        maxParticipants,
        isPublic: isPublic !== undefined ? isPublic : true,
      });

      res.status(201).json({ success: true, round });
    } catch (err) {
      if (err.name === "ValidationError") {
        return next(new AppError(err.message, 400));
      }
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

      const allowed = ["name", "description", "roundType", "order", "status", "maxParticipants", "isPublic"];
      allowed.forEach((field) => {
        if (req.body[field] !== undefined) round[field] = req.body[field];
      });
      ROUND_DATE_FIELDS.forEach((field) => {
        if (req.body[field] !== undefined) {
          round[field] = dateCheck.dates[field];
        }
      });

      await round.save();

      res.status(200).json({ success: true, round });
    } catch (err) {
      if (err.name === "ValidationError") {
        return next(new AppError(err.message, 400));
      }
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
