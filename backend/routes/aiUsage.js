const express = require("express");
const { isObjectIdOrHexString } = require("mongoose");
const { z } = require("zod");
const Event = require("../models/Event");
const { optionalAuth } = require("../middlewares/auth");
const { hasMatchingEligibility } = require("../utils/matchingEligibility");
const { AppError } = require("../utils/errorHandler");
const {
  AI_FEATURES,
  normalizeIp,
  getAiUsageStatus,
  applyAiUsageHeaders,
} = require("../utils/aiUsagePolicy");

const router = express.Router();

const usageQuerySchema = z.object({
  feature: z
    .enum([
      AI_FEATURES.IDEA_GENERATION,
      AI_FEATURES.FORM_GENERATION,
      AI_FEATURES.TEAMMATE_SUGGESTIONS,
      AI_FEATURES.AI_SHORTLISTING,
    ])
    .default(AI_FEATURES.IDEA_GENERATION),
  eventId: z.string().trim().min(1).optional(),
});

// @route   GET /api/ai/usage
// @desc    Return current synchronous AI quota metadata without consuming quota
router.get("/usage", optionalAuth, async (req, res, next) => {
  try {
    const parsed = usageQuerySchema.safeParse(req.query || {});
    if (!parsed.success) {
      return next(new AppError("Invalid AI usage query parameters.", 400));
    }

    const { feature, eventId } = parsed.data;
    const isEventFeature = feature !== AI_FEATURES.IDEA_GENERATION;

    if (eventId || isEventFeature) {
      if (!req.user) {
        return next(new AppError("Not authorized, please log in.", 401));
      }
      if (!eventId || !isObjectIdOrHexString(eventId)) {
        return next(new AppError("A valid eventId is required for this AI feature.", 400));
      }

      const event = await Event.findById(eventId).select("organizer");
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      const isAdmin = req.user.role === "admin";
      const isOwner = event.organizer?.toString() === req.user._id.toString();

      if (feature === AI_FEATURES.TEAMMATE_SUGGESTIONS) {
        if (!isAdmin && !isOwner && !(await hasMatchingEligibility(eventId, req.user))) {
          return next(new AppError("Not authorized to view AI usage for this event.", 403));
        }
      } else if (!isAdmin && !isOwner) {
        return next(new AppError("Not authorized to view AI usage for this event.", 403));
      }
    }

    const aiUsage = await getAiUsageStatus({
      feature,
      user: req.user,
      eventId: eventId || null,
      ip: normalizeIp(req),
    });

    applyAiUsageHeaders(res, aiUsage);
    res.status(200).json({
      success: true,
      aiUsage,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
