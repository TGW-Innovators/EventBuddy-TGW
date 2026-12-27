const express = require("express");
const mongoose = require("mongoose");
const { isObjectIdOrHexString } = mongoose;
const { z } = require("zod");
const router = express.Router();
const User = require("../models/User");
const Event = require("../models/Event");
const Submission = require("../models/Submission");
const AiUsageOverride = require("../models/AiUsageOverride");
const { AI_USAGE_FEATURES } = require("../models/AiUsageBucket");
const {
  AI_FEATURES,
  getPolicyConfig,
  getWindowBounds,
  getAiUsageStatus,
  getStore,
} = require("../utils/aiUsagePolicy");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");

// Protect all admin routes
router.use(protect);
router.use(authorize("admin"));

// @route   GET /api/admin/stats
// @desc    Retrieve platform wide statistics
router.get("/stats", async (req, res, next) => {
  try {
    const [userCount, eventCount, submissionCount] = await Promise.all([
      User.countDocuments(),
      Event.countDocuments(),
      Submission.countDocuments()
    ]);

    res.status(200).json({
      success: true,
      stats: {
        users: userCount,
        events: eventCount,
        submissions: submissionCount
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/admin/users
// @desc    Retrieve list of all users
router.get("/users", async (req, res, next) => {
  try {
    const users = await User.find({})
      .select("name email phone role isVerified createdAt")
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      users
    });
  } catch (err) {
    next(err);
  }
});

// @route   PUT /api/admin/users/:id/role
// @desc    Update a user's role
router.put("/users/:id/role", async (req, res, next) => {
  try {
    const { role } = req.body;
    const allowedRoles = ["organizer", "participant", "judge", "admin"];

    if (!role || !allowedRoles.includes(role)) {
      return next(new AppError("Please provide a valid role option.", 400));
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return next(new AppError("User not found.", 404));
    }

    // Prevent changing own role to avoid self-lockout
    if (user._id.toString() === req.user._id.toString()) {
      return next(new AppError("You cannot modify your own administrator role.", 400));
    }

    user.role = role;
    await user.save();

    res.status(200).json({
      success: true,
      message: `User role updated to ${role} successfully.`,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role
      }
    });
  } catch (err) {
    next(err);
  }
});

const AI_OVERRIDE_SCOPE_MAP = new Map([
  ["user", "user"],
  ["event", "event"],
]);
const AI_USAGE_FEATURE_MAP = new Map(
  AI_USAGE_FEATURES.map((feature) => [feature, feature])
);
const OBJECT_ID_HEX_PATTERN = /^[0-9a-fA-F]{24}$/;

function toCanonicalObjectIdHex(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!OBJECT_ID_HEX_PATTERN.test(trimmed)) return null;
  return new mongoose.Types.ObjectId(trimmed).toHexString();
}

const aiOverrideSchema = z.object({
  scopeType: z.enum(["user", "event"]),
  scopeId: z.string().trim().regex(OBJECT_ID_HEX_PATTERN, "scopeId must be a valid ObjectId."),
  feature: z.enum(AI_USAGE_FEATURES).default("all"),
  maxRequests: z.number().int().min(0).nullable().optional(),
  maxTokens: z.number().int().min(0).nullable().optional(),
  bypass: z.boolean().optional().default(false),
  reason: z.string().trim().min(3, "Override reason must be at least 3 characters.").max(500),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
}).refine(
  (data) => data.bypass === true || data.maxRequests !== undefined || data.maxTokens !== undefined,
  "Specify bypass: true, maxRequests, or maxTokens."
);

const aiResetSchema = z.object({
  scopeType: z.enum(["user", "event"]),
  scopeId: z.string().trim().regex(OBJECT_ID_HEX_PATTERN, "scopeId must be a valid ObjectId."),
  feature: z.enum(AI_USAGE_FEATURES).optional().default("all"),
});

// @route   GET /api/admin/ai-usage/status
// @desc    Inspect synchronous AI usage metadata for a user and/or event
router.get("/ai-usage/status", async (req, res, next) => {
  try {
    const { userId, eventId, feature = AI_FEATURES.FORM_GENERATION } = req.query;
    if (userId && !isObjectIdOrHexString(userId)) {
      return next(new AppError("Invalid userId.", 400));
    }
    if (eventId && !isObjectIdOrHexString(eventId)) {
      return next(new AppError("Invalid eventId.", 400));
    }

    const aiUsage = await getAiUsageStatus({
      feature,
      user: userId ? { _id: userId } : null,
      eventId: eventId || null,
    });

    res.status(200).json({
      success: true,
      aiUsage,
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/admin/ai-usage/overrides
// @desc    List AI usage quota overrides
router.get("/ai-usage/overrides", async (req, res, next) => {
  try {
    const { scopeType, scopeId, feature, includeExpired } = req.query;
    const filter = {};
    if (scopeType !== undefined) {
      const safeScopeType = typeof scopeType === "string" ? AI_OVERRIDE_SCOPE_MAP.get(scopeType) : null;
      if (!safeScopeType) {
        return next(new AppError("Invalid scopeType.", 400));
      }
      filter.scopeType = { $eq: safeScopeType };
    }
    if (scopeId !== undefined) {
      const safeScopeId = toCanonicalObjectIdHex(scopeId);
      if (!safeScopeId) {
        return next(new AppError("Invalid scopeId.", 400));
      }
      filter.scopeId = { $eq: safeScopeId };
    }
    if (feature !== undefined) {
      const safeFeature = typeof feature === "string" ? AI_USAGE_FEATURE_MAP.get(feature) : null;
      if (!safeFeature) {
        return next(new AppError("Invalid feature.", 400));
      }
      filter.feature = { $eq: safeFeature };
    }
    if (String(includeExpired).toLowerCase() !== "true") {
      filter.$or = [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }];
    }

    const overrides = await AiUsageOverride.find(filter)
      .populate("createdBy", "name email")
      .populate("updatedBy", "name email")
      .sort({ updatedAt: -1 });

    res.status(200).json({
      success: true,
      overrides,
    });
  } catch (err) {
    next(err);
  }
});

// @route   PUT /api/admin/ai-usage/overrides
// @desc    Create or update an audited AI usage quota override
router.put("/ai-usage/overrides", async (req, res, next) => {
  try {
    const parsed = aiOverrideSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(new AppError(parsed.error.issues[0].message, 400));
    }

    const { maxRequests, maxTokens, bypass, reason, expiresAt } = parsed.data;
    const safeScopeType = AI_OVERRIDE_SCOPE_MAP.get(parsed.data.scopeType);
    const safeScopeId = toCanonicalObjectIdHex(parsed.data.scopeId);
    const safeFeature = AI_USAGE_FEATURE_MAP.get(parsed.data.feature);
    if (!safeScopeType || !safeScopeId || !safeFeature) {
      return next(new AppError("Invalid override scope parameters.", 400));
    }

    const parsedExpiry = expiresAt ? new Date(expiresAt) : null;
    if (parsedExpiry && parsedExpiry <= new Date()) {
      return next(new AppError("expiresAt must be in the future.", 400));
    }

    const targetObjectId = new mongoose.Types.ObjectId(safeScopeId);
    const targetExists = safeScopeType === "user"
      ? await User.exists({ _id: { $eq: targetObjectId } })
      : await Event.exists({ _id: { $eq: targetObjectId } });
    if (!targetExists) {
      return next(new AppError(`${safeScopeType === "user" ? "User" : "Event"} not found.`, 404));
    }

    const update = {
      scopeType: safeScopeType,
      scopeId: safeScopeId,
      feature: safeFeature,
      maxRequests: maxRequests === undefined ? null : maxRequests,
      maxTokens: maxTokens === undefined ? null : maxTokens,
      bypass: Boolean(bypass),
      reason: String(reason),
      expiresAt: parsedExpiry,
      updatedBy: req.user._id,
    };

    const override = await AiUsageOverride.findOneAndUpdate(
      {
        scopeType: { $eq: safeScopeType },
        scopeId: { $eq: safeScopeId },
        feature: { $eq: safeFeature },
      },
      {
        $set: update,
        $setOnInsert: { createdBy: req.user._id },
      },
      { returnDocument: "after", upsert: true, runValidators: true }
    );

    res.status(200).json({
      success: true,
      message: "AI usage override saved.",
      override,
    });
  } catch (err) {
    next(err);
  }
});

// @route   DELETE /api/admin/ai-usage/overrides/:id
// @desc    Remove an AI usage quota override
router.delete("/ai-usage/overrides/:id", async (req, res, next) => {
  try {
    if (!isObjectIdOrHexString(req.params.id)) {
      return next(new AppError("Invalid override ID.", 400));
    }
    const deleted = await AiUsageOverride.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return next(new AppError("AI usage override not found.", 404));
    }

    res.status(200).json({
      success: true,
      message: "AI usage override removed.",
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/admin/ai-usage/reset
// @desc    Reset current-window synchronous AI usage counters for a user or event
router.post("/ai-usage/reset", async (req, res, next) => {
  try {
    const parsed = aiResetSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(new AppError(parsed.error.issues[0].message, 400));
    }

    const { scopeType, scopeId, feature } = parsed.data;
    const policy = getPolicyConfig();
    const bounds = getWindowBounds(Date.now(), policy.windowMs);
    const { deletedCount } = await getStore().resetBuckets({
      scopeType,
      scopeId,
      feature,
      windowStart: bounds.windowStart,
    });

    res.status(200).json({
      success: true,
      message: `Reset ${deletedCount} AI usage bucket(s) for ${scopeType} ${scopeId}.`,
      deletedCount,
      windowStart: bounds.windowStart.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
