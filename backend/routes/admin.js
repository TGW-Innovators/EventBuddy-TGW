const express = require("express");
const router = express.Router();
const User = require("../models/User");
const Event = require("../models/Event");
const Submission = require("../models/Submission");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");

const DEFAULT_ADMIN_USERS_PAGE_SIZE = 10;
const MAX_ADMIN_USERS_PAGE_SIZE = 50;
const MAX_ADMIN_USERS_SEARCH_LENGTH = 100;
const ADMIN_USER_ROLES = ["organizer", "participant", "judge", "admin"];
const ADMIN_USER_LIST_FIELDS = "name email phone role isVerified createdAt";

function parsePaginationParam(raw, name, { defaultValue, max } = {}) {
  if (raw === undefined || raw === "") return { value: defaultValue };
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    return { error: `${name} must be a positive integer.` };
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { error: `${name} must be at least 1.` };
  }
  if (max !== undefined && parsed > max) {
    return { error: `${name} must not exceed ${max}.` };
  }
  return { value: parsed };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildAdminUsersFilter(query) {
  const filter = {};
  const rawSearch = query.q;
  if (rawSearch !== undefined && rawSearch !== "") {
    if (typeof rawSearch !== "string") {
      return { error: "Search must be a string." };
    }
    const search = rawSearch.trim();
    if (search.length > MAX_ADMIN_USERS_SEARCH_LENGTH) {
      return { error: `Search must not exceed ${MAX_ADMIN_USERS_SEARCH_LENGTH} characters.` };
    }
    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: pattern }, { email: pattern }];
    }
  }

  const rawRole = query.role;
  if (rawRole !== undefined && rawRole !== "") {
    if (typeof rawRole !== "string" || !ADMIN_USER_ROLES.includes(rawRole.trim())) {
      return { error: "Role must be one of organizer, participant, judge, or admin." };
    }
    filter.role = rawRole.trim();
  }

  return { filter };
}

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
// @desc    Retrieve a paginated, filterable list of users
router.get("/users", async (req, res, next) => {
  try {
    const pageParam = parsePaginationParam(req.query.page, "Page", { defaultValue: 1 });
    if (pageParam.error) return next(new AppError(pageParam.error, 400));

    const limitParam = parsePaginationParam(req.query.limit, "Limit", {
      defaultValue: DEFAULT_ADMIN_USERS_PAGE_SIZE,
      max: MAX_ADMIN_USERS_PAGE_SIZE,
    });
    if (limitParam.error) return next(new AppError(limitParam.error, 400));

    const built = buildAdminUsersFilter(req.query);
    if (built.error) return next(new AppError(built.error, 400));

    const page = pageParam.value;
    const limit = limitParam.value;
    const skip = (page - 1) * limit;
    const filter = built.filter;

    const [totalCount, users] = await Promise.all([
      User.countDocuments(filter),
      User.find(filter)
        .select(ADMIN_USER_LIST_FIELDS)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
    ]);

    const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / limit);
    const hasMore = page < totalPages;

    res.status(200).json({
      success: true,
      users,
      totalCount,
      totalPages,
      currentPage: page,
      limit,
      hasMore,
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

module.exports = router;
module.exports.DEFAULT_ADMIN_USERS_PAGE_SIZE = DEFAULT_ADMIN_USERS_PAGE_SIZE;
module.exports.MAX_ADMIN_USERS_PAGE_SIZE = MAX_ADMIN_USERS_PAGE_SIZE;
module.exports.ADMIN_USER_LIST_FIELDS = ADMIN_USER_LIST_FIELDS;
