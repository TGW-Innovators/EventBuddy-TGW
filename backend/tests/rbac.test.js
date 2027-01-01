const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const {
  PERMISSIONS,
  VALID_ROLES,
  normalizeRole,
  hasPermission,
  isSuperAdminRole,
} = require("../utils/rbac");
const { authorize } = require("../middlewares/auth");
const {
  resolveEventTenantContext,
  requirePermission,
  scopeByTenantOrEvent,
} = require("../middlewares/rbac");
const Event = require("../models/Event");
const Organization = require("../models/Organization");
const EventMembership = require("../models/EventMembership");
const Registration = require("../models/Registration");
const { verifyEventAccess } = require("../socket");

const origEventFindById = Event.findById;
const origOrgFindOne = Organization.findOne;
const origMembershipFindOne = EventMembership.findOne;
const origRegFindOne = Registration.findOne;

afterEach(() => {
  Event.findById = origEventFindById;
  Organization.findOne = origOrgFindOne;
  EventMembership.findOne = origMembershipFindOne;
  Registration.findOne = origRegFindOne;
});

function mockSelect(value) {
  return {
    select: async () => value,
  };
}

describe("RBAC Permission Matrix", () => {
  it("normalizes role aliases and supports all tenant roles", () => {
    assert.equal(normalizeRole("admin"), "super_admin");
    assert.equal(normalizeRole("participant"), "attendee");
    assert.equal(normalizeRole("Vendor"), "vendor");
    assert.equal(normalizeRole("speaker"), "speaker");
    assert.ok(VALID_ROLES.includes("super_admin"));
    assert.ok(VALID_ROLES.includes("organizer"));
    assert.ok(VALID_ROLES.includes("vendor"));
    assert.ok(VALID_ROLES.includes("speaker"));
    assert.ok(VALID_ROLES.includes("judge"));
    assert.ok(VALID_ROLES.includes("attendee"));
  });

  it("enforces granular permissions per role", () => {
    assert.equal(isSuperAdminRole("admin"), true);
    assert.equal(isSuperAdminRole("super_admin"), true);
    assert.equal(hasPermission("super_admin", PERMISSIONS.ORGANIZATION_MANAGE), true);

    assert.equal(hasPermission("organizer", PERMISSIONS.EVENT_MANAGE_TEAM), true);
    assert.equal(hasPermission("organizer", PERMISSIONS.ORGANIZATION_MANAGE), false);

    assert.equal(hasPermission("vendor", PERMISSIONS.VENDOR_MANAGE), true);
    assert.equal(hasPermission("vendor", PERMISSIONS.SUBMISSION_OVERRIDE), false);
    assert.equal(hasPermission("vendor", PERMISSIONS.EVENT_DELETE), false);

    assert.equal(hasPermission("speaker", PERMISSIONS.SPEAKER_MANAGE), true);
    assert.equal(hasPermission("speaker", PERMISSIONS.EMAIL_SCHEDULE), false);

    assert.equal(hasPermission("judge", PERMISSIONS.SUBMISSION_OVERRIDE), true);
    assert.equal(hasPermission("judge", PERMISSIONS.EVENT_DELETE), false);

    assert.equal(hasPermission("attendee", PERMISSIONS.SUBMISSION_CREATE), true);
    assert.equal(hasPermission("attendee", PERMISSIONS.SUBMISSION_OVERRIDE), false);
  });

  it("authorize middleware maps super_admin/admin and attendee/participant aliases", () => {
    const mw = authorize("organizer", "admin");

    let nextErr = null;
    mw({ user: { role: "super_admin" } }, {}, (err) => {
      nextErr = err || null;
    });
    assert.equal(nextErr, null);

    mw({ user: { role: "vendor" } }, {}, (err) => {
      nextErr = err || null;
    });
    assert.equal(nextErr?.statusCode, 403);
  });
});

describe("Multi-Tenant Event Isolation Middleware", () => {
  it("isolates events across tenants and blocks cross-event access", async () => {
    const eventA = {
      _id: "507f1f77bcf86cd799439011",
      organizer: "507f1f77bcf86cd799439021",
      organization: "507f1f77bcf86cd799439031",
      judges: [],
      status: "published",
      visibility: "private",
    };
    const eventB = {
      _id: "507f1f77bcf86cd799439012",
      organizer: "507f1f77bcf86cd799439022",
      organization: "507f1f77bcf86cd799439032",
      judges: [],
      status: "published",
      visibility: "private",
    };

    Event.findById = (id) => mockSelect(id === eventA._id ? eventA : eventB);
    EventMembership.findOne = async () => null;
    Organization.findOne = () => mockSelect(null);
    Registration.findOne = () => mockSelect(null);

    // Organizer of Event A cannot access Event B
    const ctx = await resolveEventTenantContext(
      { _id: eventA.organizer, role: "organizer", isVerified: true },
      eventB._id
    );
    assert.equal(ctx.allowed, false);
    assert.equal(ctx.status, 403);

    // Super Admin can access Event B across tenants
    const adminCtx = await resolveEventTenantContext(
      { _id: "507f1f77bcf86cd799439099", role: "super_admin", isVerified: true },
      eventB._id
    );
    assert.equal(adminCtx.allowed, true);
    assert.equal(adminCtx.role, "super_admin");
    assert.equal(adminCtx.tenantId, eventB.organization);
  });

  it("enforces per-event EventMembership roles and blocks missing permissions", async () => {
    const eventId = "507f1f77bcf86cd799439011";
    const vendorId = "507f1f77bcf86cd799439041";

    Event.findById = () =>
      mockSelect({
        _id: eventId,
        organizer: "507f1f77bcf86cd799439021",
        organization: null,
        judges: [],
        status: "published",
        visibility: "public",
      });
    EventMembership.findOne = async ({ user }) =>
      user === vendorId ? { role: "vendor", permissions: [] } : null;
    Registration.findOne = () => mockSelect(null);

    const vendorAllowMw = requirePermission(PERMISSIONS.VENDOR_MANAGE);
    const reqAllow = {
      params: { eventId },
      user: { _id: vendorId, role: "participant", isVerified: true },
    };
    let allowErr = null;
    await vendorAllowMw(reqAllow, {}, (err) => {
      allowErr = err || null;
    });
    assert.equal(allowErr, null);
    assert.equal(reqAllow.tenantContext.role, "vendor");

    const vendorDenyMw = requirePermission(PERMISSIONS.SUBMISSION_OVERRIDE);
    let denyErr = null;
    await vendorDenyMw(reqAllow, {}, (err) => {
      denyErr = err || null;
    });
    assert.equal(denyErr?.statusCode, 403);
  });

  it("grants organization members access only to their organization's events", async () => {
    const orgId = "507f1f77bcf86cd799439031";
    const memberId = "507f1f77bcf86cd799439051";

    Event.findById = () =>
      mockSelect({
        _id: "507f1f77bcf86cd799439011",
        organizer: "507f1f77bcf86cd799439021",
        organization: orgId,
        judges: [],
        status: "published",
        visibility: "private",
      });
    EventMembership.findOne = async () => null;
    Organization.findOne = () =>
      mockSelect({
        _id: orgId,
        owner: "507f1f77bcf86cd799439021",
        members: [{ user: memberId, role: "speaker", permissions: [] }],
      });
    Registration.findOne = () => mockSelect(null);

    const ctx = await resolveEventTenantContext(
      { _id: memberId, role: "participant", isVerified: true },
      "507f1f77bcf86cd799439011"
    );
    assert.equal(ctx.allowed, true);
    assert.equal(ctx.role, "speaker");
    assert.equal(ctx.permissions.has(PERMISSIONS.SPEAKER_MANAGE), true);
    assert.equal(ctx.permissions.has(PERMISSIONS.EVENT_DELETE), false);
  });

  it("scopeByTenantOrEvent strictly scopes queries by event or organization", () => {
    const scopedEventQuery = scopeByTenantOrEvent(
      {
        tenantContext: {
          eventId: "507f1f77bcf86cd799439011",
          event: { _id: "507f1f77bcf86cd799439011" },
        },
      },
      { status: "active" }
    );
    assert.deepEqual(scopedEventQuery, {
      status: "active",
      event: "507f1f77bcf86cd799439011",
    });

    const scopedOrgQuery = scopeByTenantOrEvent(
      { user: { role: "organizer", organization: "507f1f77bcf86cd799439031" } },
      { status: "published" }
    );
    assert.deepEqual(scopedOrgQuery, {
      status: "published",
      organization: "507f1f77bcf86cd799439031",
    });
  });

  it("verifyEventAccess enforces EventMembership roles on WebSocket channels", async () => {
    const eventId = "507f1f77bcf86cd799439011";
    const speakerId = "507f1f77bcf86cd799439061";
    const outsiderId = "507f1f77bcf86cd799439062";

    Event.findById = () =>
      mockSelect({
        _id: eventId,
        organizer: "507f1f77bcf86cd799439021",
        visibility: "private",
        status: "published",
        judges: [],
      });
    EventMembership.findOne = async ({ user }) =>
      user === speakerId ? { role: "speaker" } : null;
    Registration.findOne = async () => null;

    const allowed = await verifyEventAccess(eventId, {
      _id: speakerId,
      role: "participant",
      isVerified: true,
    });
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.role, "speaker");

    const denied = await verifyEventAccess(eventId, {
      _id: outsiderId,
      role: "participant",
      isVerified: true,
    });
    assert.equal(denied.allowed, false);
  });
});
