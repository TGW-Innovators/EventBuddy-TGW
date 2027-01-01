const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Organization = require("../models/Organization");
const EventMembership = require("../models/EventMembership");
const User = require("../models/User");
const { protect, authorize } = require("../middlewares/auth");
const { requirePermission, scopeByTenantOrEvent } = require("../middlewares/rbac");
const { AppError } = require("../utils/errorHandler");
const {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  VALID_ROLES,
  isSuperAdminRole,
  normalizeRole,
} = require("../utils/rbac");

const isValidObjectId = (id) =>
  typeof id === "string" && mongoose.isObjectIdOrHexString(id.trim());

// @route   GET /api/rbac/permissions
// @desc    Inspect available roles and granular permissions
router.get("/permissions", protect, (req, res) => {
  res.status(200).json({
    success: true,
    roles: VALID_ROLES,
    rolePermissions: ROLE_PERMISSIONS,
  });
});

// @route   POST /api/rbac/organizations
// @desc    Create a new organization tenant
router.post(
  "/organizations",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
      if (!name || name.length < 2) {
        return next(new AppError("Organization name must be at least 2 characters.", 400));
      }

      const rawSlug =
        typeof req.body?.slug === "string" && req.body.slug.trim()
          ? req.body.slug.trim()
          : name;
      const collapsedSlug = rawSlug
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-");
      let start = 0;
      let end = collapsedSlug.length;
      while (start < end && collapsedSlug[start] === "-") start += 1;
      while (end > start && collapsedSlug[end - 1] === "-") end -= 1;
      const slug = collapsedSlug.slice(start, end);

      if (!slug) {
        return next(new AppError("Valid organization slug is required.", 400));
      }

      const existing = await Organization.findOne({ slug });
      if (existing) {
        return next(new AppError("An organization with this slug already exists.", 409));
      }

      const organization = await Organization.create({
        name,
        slug,
        owner: req.user._id,
        members: [
          {
            user: req.user._id,
            role: isSuperAdminRole(req.user.role) ? "super_admin" : "organizer",
            permissions: [],
          },
        ],
      });

      if (!req.user.organization) {
        await User.updateOne(
          { _id: req.user._id, organization: null },
          { $set: { organization: organization._id } }
        );
      }

      res.status(201).json({
        success: true,
        organization,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/rbac/organizations/my
// @desc    List organizations accessible to the authenticated user
router.get("/organizations/my", protect, async (req, res, next) => {
  try {
    const query = isSuperAdminRole(req.user.role)
      ? {}
      : {
          isActive: true,
          $or: [{ owner: req.user._id }, { "members.user": req.user._id }],
        };

    const organizations = await Organization.find(query)
      .select("name slug owner members isActive createdAt")
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      organizations,
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/rbac/events/:eventId/members
// @desc    List per-event RBAC memberships (strictly scoped by event/tenant)
router.get(
  "/events/:eventId/members",
  protect,
  requirePermission(PERMISSIONS.EVENT_MANAGE_TEAM),
  async (req, res, next) => {
    try {
      const scopedQuery = scopeByTenantOrEvent(req, { status: "active" });
      const members = await EventMembership.find(scopedQuery)
        .populate("user", "name email role")
        .sort({ createdAt: 1 });

      res.status(200).json({
        success: true,
        tenantId: req.tenantContext.tenantId,
        members,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/rbac/events/:eventId/members
// @desc    Assign or update a user's role & permissions for a specific event
router.post(
  "/events/:eventId/members",
  protect,
  requirePermission(PERMISSIONS.EVENT_MANAGE_TEAM),
  async (req, res, next) => {
    try {
      const { userId, role, permissions } = req.body || {};
      if (!isValidObjectId(userId)) {
        return next(new AppError("Valid userId is required.", 400));
      }

      const normalizedRole = normalizeRole(role);
      if (!VALID_ROLES.includes(normalizedRole)) {
        return next(
          new AppError(`Invalid role. Allowed roles: ${VALID_ROLES.join(", ")}`, 400)
        );
      }

      if (normalizedRole === "super_admin" && !isSuperAdminRole(req.user.role)) {
        return next(
          new AppError("Only a super admin can assign the super_admin role.", 403)
        );
      }

      const targetUser = await User.findById(userId).select("_id name email");
      if (!targetUser) {
        return next(new AppError("Target user not found.", 404));
      }

      const allValidPermissions = new Set(Object.values(PERMISSIONS));
      const cleanPermissions = Array.isArray(permissions)
        ? [...new Set(permissions.filter((p) => allValidPermissions.has(p)))]
        : [];

      const event = req.tenantContext.event;
      const membership = await EventMembership.findOneAndUpdate(
        { event: event._id, user: targetUser._id },
        {
          $set: {
            organization: event.organization || null,
            role: normalizedRole,
            permissions: cleanPermissions,
            status: "active",
            assignedBy: req.user._id,
          },
        },
        { new: true, upsert: true, runValidators: true }
      ).populate("user", "name email role");

      res.status(200).json({
        success: true,
        membership,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   DELETE /api/rbac/events/:eventId/members/:userId
// @desc    Revoke a user's per-event RBAC membership
router.delete(
  "/events/:eventId/members/:userId",
  protect,
  requirePermission(PERMISSIONS.EVENT_MANAGE_TEAM),
  async (req, res, next) => {
    try {
      if (!isValidObjectId(req.params.userId)) {
        return next(new AppError("Invalid userId.", 400));
      }

      const scopedFilter = scopeByTenantOrEvent(req, {
        user: req.params.userId,
        status: "active",
      });

      const revoked = await EventMembership.findOneAndUpdate(
        scopedFilter,
        { $set: { status: "revoked" } },
        { new: true }
      );

      if (!revoked) {
        return next(new AppError("Active event membership not found.", 404));
      }

      res.status(200).json({
        success: true,
        message: "Event membership revoked.",
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
