/**
 * Centralized Role-Based Access Control (RBAC) & Multi-Tenant Permission Matrix.
 * Supports organization/event-scoped roles:
 * - super_admin (alias: admin)
 * - organizer
 * - vendor
 * - speaker
 * - judge
 * - attendee (alias: participant)
 */

const PERMISSIONS = Object.freeze({
  ORGANIZATION_MANAGE: "organization:manage",
  ORGANIZATION_READ: "organization:read",

  EVENT_CREATE: "event:create",
  EVENT_READ: "event:read",
  EVENT_UPDATE: "event:update",
  EVENT_DELETE: "event:delete",
  EVENT_MANAGE_STATUS: "event:manage_status",
  EVENT_MANAGE_TEAM: "event:manage_team",
  EVENT_MANAGE_JUDGES: "event:manage_judges",
  EVENT_MANAGE_RUBRIC: "event:manage_rubric",

  TRACK_READ: "track:read",
  TRACK_MANAGE: "track:manage",

  ROUND_READ: "round:read",
  ROUND_MANAGE: "round:manage",

  FORM_READ: "form:read",
  FORM_MANAGE: "form:manage",
  FORM_EXPORT: "form:export",

  REGISTRATION_READ: "registration:read",
  REGISTRATION_MANAGE: "registration:manage",
  REGISTRATION_SELF: "registration:self",

  SUBMISSION_CREATE: "submission:create",
  SUBMISSION_READ: "submission:read",
  SUBMISSION_SCREEN: "submission:screen",
  SUBMISSION_OVERRIDE: "submission:override",
  SUBMISSION_SHORTLIST: "submission:shortlist",
  SUBMISSION_EXPORT: "submission:export",

  ANNOUNCEMENT_READ: "announcement:read",
  ANNOUNCEMENT_CREATE: "announcement:create",
  ANNOUNCEMENT_MANAGE: "announcement:manage",

  EMAIL_SCHEDULE: "email:schedule",

  SCHEDULING_READ: "scheduling:read",
  SCHEDULING_MANAGE: "scheduling:manage",

  COMMUNITY_READ: "community:read",
  COMMUNITY_WRITE: "community:write",
  COMMUNITY_MODERATE: "community:moderate",

  MATCHING_PARTICIPATE: "matching:participate",
  MATCHING_READ: "matching:read",

  VENDOR_MANAGE: "vendor:manage",
  SPEAKER_MANAGE: "speaker:manage",
});

const ROLE_ALIASES = Object.freeze({
  admin: "super_admin",
  participant: "attendee",
});

const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

const ROLE_PERMISSIONS = Object.freeze({
  super_admin: ALL_PERMISSIONS,
  organizer: [
    PERMISSIONS.ORGANIZATION_READ,
    PERMISSIONS.EVENT_CREATE,
    PERMISSIONS.EVENT_READ,
    PERMISSIONS.EVENT_UPDATE,
    PERMISSIONS.EVENT_DELETE,
    PERMISSIONS.EVENT_MANAGE_STATUS,
    PERMISSIONS.EVENT_MANAGE_TEAM,
    PERMISSIONS.EVENT_MANAGE_JUDGES,
    PERMISSIONS.EVENT_MANAGE_RUBRIC,
    PERMISSIONS.TRACK_READ,
    PERMISSIONS.TRACK_MANAGE,
    PERMISSIONS.ROUND_READ,
    PERMISSIONS.ROUND_MANAGE,
    PERMISSIONS.FORM_READ,
    PERMISSIONS.FORM_MANAGE,
    PERMISSIONS.FORM_EXPORT,
    PERMISSIONS.REGISTRATION_READ,
    PERMISSIONS.REGISTRATION_MANAGE,
    PERMISSIONS.SUBMISSION_READ,
    PERMISSIONS.SUBMISSION_SCREEN,
    PERMISSIONS.SUBMISSION_OVERRIDE,
    PERMISSIONS.SUBMISSION_SHORTLIST,
    PERMISSIONS.SUBMISSION_EXPORT,
    PERMISSIONS.ANNOUNCEMENT_READ,
    PERMISSIONS.ANNOUNCEMENT_CREATE,
    PERMISSIONS.ANNOUNCEMENT_MANAGE,
    PERMISSIONS.EMAIL_SCHEDULE,
    PERMISSIONS.SCHEDULING_READ,
    PERMISSIONS.SCHEDULING_MANAGE,
    PERMISSIONS.COMMUNITY_READ,
    PERMISSIONS.COMMUNITY_WRITE,
    PERMISSIONS.COMMUNITY_MODERATE,
    PERMISSIONS.MATCHING_READ,
    PERMISSIONS.VENDOR_MANAGE,
    PERMISSIONS.SPEAKER_MANAGE,
  ],
  vendor: [
    PERMISSIONS.EVENT_READ,
    PERMISSIONS.TRACK_READ,
    PERMISSIONS.ROUND_READ,
    PERMISSIONS.ANNOUNCEMENT_READ,
    PERMISSIONS.SCHEDULING_READ,
    PERMISSIONS.COMMUNITY_READ,
    PERMISSIONS.COMMUNITY_WRITE,
    PERMISSIONS.VENDOR_MANAGE,
  ],
  speaker: [
    PERMISSIONS.EVENT_READ,
    PERMISSIONS.TRACK_READ,
    PERMISSIONS.ROUND_READ,
    PERMISSIONS.ANNOUNCEMENT_READ,
    PERMISSIONS.SCHEDULING_READ,
    PERMISSIONS.COMMUNITY_READ,
    PERMISSIONS.COMMUNITY_WRITE,
    PERMISSIONS.SPEAKER_MANAGE,
  ],
  judge: [
    PERMISSIONS.EVENT_READ,
    PERMISSIONS.TRACK_READ,
    PERMISSIONS.ROUND_READ,
    PERMISSIONS.SUBMISSION_READ,
    PERMISSIONS.SUBMISSION_OVERRIDE,
    PERMISSIONS.ANNOUNCEMENT_READ,
    PERMISSIONS.COMMUNITY_READ,
    PERMISSIONS.COMMUNITY_WRITE,
    PERMISSIONS.COMMUNITY_MODERATE,
  ],
  attendee: [
    PERMISSIONS.EVENT_READ,
    PERMISSIONS.TRACK_READ,
    PERMISSIONS.ROUND_READ,
    PERMISSIONS.REGISTRATION_SELF,
    PERMISSIONS.SUBMISSION_CREATE,
    PERMISSIONS.ANNOUNCEMENT_READ,
    PERMISSIONS.COMMUNITY_READ,
    PERMISSIONS.COMMUNITY_WRITE,
    PERMISSIONS.MATCHING_PARTICIPATE,
    PERMISSIONS.MATCHING_READ,
  ],
});

const VALID_ROLES = Object.freeze(Object.keys(ROLE_PERMISSIONS));

function normalizeRole(role) {
  if (typeof role !== "string") return "";
  const cleaned = role.trim().toLowerCase();
  return ROLE_ALIASES[cleaned] || cleaned;
}

function getRolePermissions(role, extraPermissions = []) {
  const normalized = normalizeRole(role);
  const base = ROLE_PERMISSIONS[normalized] || [];
  const validExtras = Array.isArray(extraPermissions)
    ? extraPermissions.filter((p) => ALL_PERMISSIONS.includes(p))
    : [];
  return new Set([...base, ...validExtras]);
}

function hasPermission(role, permission, extraPermissions = []) {
  if (!permission) return false;
  return getRolePermissions(role, extraPermissions).has(permission);
}

function isSuperAdminRole(role) {
  return normalizeRole(role) === "super_admin";
}

function canQueryModel(Model, method = "findOne") {
  if (!Model || typeof Model[method] !== "function") return false;
  if (Object.prototype.hasOwnProperty.call(Model, method)) return true;
  if (Model.db && Model.db.readyState !== 1) return false;
  return true;
}

module.exports = {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROLE_ALIASES,
  VALID_ROLES,
  normalizeRole,
  getRolePermissions,
  hasPermission,
  isSuperAdminRole,
  canQueryModel,
};
