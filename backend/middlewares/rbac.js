const mongoose = require("mongoose");
const Event = require("../models/Event");
const Organization = require("../models/Organization");
const EventMembership = require("../models/EventMembership");
const Registration = require("../models/Registration");
const { AppError } = require("../utils/errorHandler");
const {
  getRolePermissions,
  isSuperAdminRole,
  normalizeRole,
  canQueryModel,
} = require("../utils/rbac");

/**
 * Resolves the authenticated user's tenant/event role and granular permissions
 * for a given event. Enforces strict multi-tenant event isolation:
 * - Super Admins (`admin` / `super_admin`) have full cross-tenant access.
 * - Event organizers (`event.organizer`) have organizer permissions for their event.
 * - Organization owners/members have their organization role on events belonging to that organization.
 * - Active `EventMembership` records grant per-event role + custom permissions (`organizer`, `vendor`, `speaker`, `judge`, `attendee`).
 * - Assigned `event.judges` receive `judge` permissions on that event.
 * - Confirmed `Registration` holders receive `attendee` permissions on that event.
 */
async function resolveEventTenantContext(user, eventId) {
  if (!user || user.isVerified === false) {
    return { allowed: false, status: 401, reason: "Verified authentication required." };
  }

  let safeEventId = null;
  if (typeof eventId === "string") {
    safeEventId = eventId.trim();
  } else if (eventId instanceof mongoose.Types.ObjectId) {
    safeEventId = eventId.toString();
  } else if (eventId && typeof eventId === "object" && typeof eventId._id === "string") {
    safeEventId = eventId._id.trim();
  }

  if (!safeEventId) {
    return { allowed: false, status: 400, reason: "Event ID is required." };
  }

  let event;
  try {
    event = await Event.findById(safeEventId).select(
      "_id organizer organization judges status visibility"
    );
  } catch (err) {
    if (err?.name === "CastError") {
      return { allowed: false, status: 400, reason: "Invalid event ID." };
    }
    throw err;
  }

  if (!event) {
    return { allowed: false, status: 404, reason: "Event not found." };
  }

  const tenantId = event.organization
    ? event.organization.toString()
    : event.organizer
      ? event.organizer.toString()
      : null;

  if (isSuperAdminRole(user.role)) {
    return {
      allowed: true,
      event,
      eventId: event._id.toString(),
      tenantId,
      role: "super_admin",
      permissions: getRolePermissions("super_admin"),
    };
  }

  const userIdStr = user._id.toString();

  // Event owner is always an organizer for their own event
  if (event.organizer && event.organizer.toString() === userIdStr) {
    return {
      allowed: true,
      event,
      eventId: event._id.toString(),
      tenantId,
      role: "organizer",
      permissions: getRolePermissions("organizer"),
    };
  }

  // Per-event RBAC membership
  if (canQueryModel(EventMembership, "findOne")) {
    const membership = await EventMembership.findOne({
      event: event._id,
      user: user._id,
      status: "active",
    });
    if (membership) {
      const role = normalizeRole(membership.role);
      return {
        allowed: true,
        event,
        eventId: event._id.toString(),
        tenantId,
        role,
        permissions: getRolePermissions(role, membership.permissions),
      };
    }
  }

  // Organization-level membership for events owned by an organization
  if (event.organization && canQueryModel(Organization, "findOne")) {
    const org = await Organization.findOne({
      _id: event.organization,
      isActive: true,
    }).select("owner members");
    if (org) {
      if (org.owner && org.owner.toString() === userIdStr) {
        return {
          allowed: true,
          event,
          eventId: event._id.toString(),
          tenantId,
          role: "organizer",
          permissions: getRolePermissions("organizer"),
        };
      }
      const orgMember = Array.isArray(org.members)
        ? org.members.find((m) => m.user && m.user.toString() === userIdStr)
        : null;
      if (orgMember) {
        const role = normalizeRole(orgMember.role);
        return {
          allowed: true,
          event,
          eventId: event._id.toString(),
          tenantId,
          role,
          permissions: getRolePermissions(role, orgMember.permissions),
        };
      }
    }
  }

  // Legacy assigned judge panel check
  if (
    Array.isArray(event.judges) &&
    event.judges.some(
      (j) =>
        (j.user && j.user.toString() === userIdStr) ||
        (user.email &&
          j.email &&
          j.email.toLowerCase() === user.email.toLowerCase())
    )
  ) {
    return {
      allowed: true,
      event,
      eventId: event._id.toString(),
      tenantId,
      role: "judge",
      permissions: getRolePermissions("judge"),
    };
  }

  // Confirmed registration check -> attendee permissions
  const registration = await Registration.findOne({
    event: event._id,
    $or: [
      { participant: { $in: [user._id] } },
      {
        teamMembers: {
          $elemMatch: { status: "accepted", user: { $in: [user._id] } },
        },
      },
      ...(user.email
        ? [
            {
              teamMembers: {
                $elemMatch: {
                  status: "accepted",
                  user: null,
                  email: { $in: [user.email.toLowerCase()] },
                },
              },
            },
          ]
        : []),
    ],
    status: "registered",
  }).select("_id");

  if (registration) {
    return {
      allowed: true,
      event,
      eventId: event._id.toString(),
      tenantId,
      role: "attendee",
      permissions: getRolePermissions("attendee"),
    };
  }

  return {
    allowed: false,
    status: 403,
    reason: "Forbidden: You do not have access to this event tenant.",
  };
}

/**
 * Extracts eventId from standard route params, query, or body.
 */
function extractEventIdFromRequest(req) {
  const candidates = [
    req.params?.eventId,
    req.params?.id,
    req.body?.eventId,
    req.query?.eventId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

/**
 * Middleware enforcing a granular RBAC permission scoped to the target event/tenant.
 */
function requirePermission(permission, options = {}) {
  const resolveEventId = options.resolveEventId || extractEventIdFromRequest;

  return async (req, res, next) => {
    try {
      const eventId = await resolveEventId(req);
      const context = await resolveEventTenantContext(req.user, eventId);

      if (!context.allowed) {
        return next(new AppError(context.reason, context.status));
      }

      if (!context.permissions.has(permission)) {
        return next(
          new AppError(
            `Forbidden: Role '${context.role}' lacks '${permission}' permission for this event.`,
            403
          )
        );
      }

      req.tenantContext = context;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Scopes a MongoDB query object strictly to the active tenant/event context
 * so queries never leak records across tenants or events.
 */
function scopeByTenantOrEvent(req, baseQuery = {}) {
  const scoped = { ...baseQuery };
  if (req?.tenantContext?.eventId) {
    scoped.event = req.tenantContext.event._id || req.tenantContext.eventId;
  } else if (req?.user?.organization && !isSuperAdminRole(req.user.role)) {
    scoped.organization = req.user.organization;
  }
  return scoped;
}

module.exports = {
  resolveEventTenantContext,
  requirePermission,
  scopeByTenantOrEvent,
  extractEventIdFromRequest,
};
