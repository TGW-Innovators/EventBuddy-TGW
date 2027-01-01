const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "event-audit-test-secret";

const Event = require("../models/Event");
const EventAudit = require("../models/EventAudit");
const User = require("../models/User");
const eventsRouter = require("../routes/events");
const {
  AUDIT_ACTIONS,
  buildFieldChanges,
  sanitizeAuditValue,
  recordEventAudit,
} = require("../utils/eventAuditService");
const { errorHandler } = require("../utils/errorHandler");

describe("Event audit helper", () => {
  test("attributes an entry to the supplied actor", async (t) => {
    const create = t.mock.method(EventAudit, "create", async (data) => data);
    await recordEventAudit({
      actorId: "actor-123",
      eventId: "event-456",
      action: AUDIT_ACTIONS.UPDATED,
      before: { title: "Old" },
      after: { title: "New" },
      fields: ["title"],
    });

    assert.equal(create.mock.calls[0].arguments[0].actor, "actor-123");
    assert.equal(create.mock.calls[0].arguments[0].event, "event-456");
    assert.equal(create.mock.calls[0].arguments[0].action, AUDIT_ACTIONS.UPDATED);
    assert.deepEqual(create.mock.calls[0].arguments[0].changes, [
      { field: "title", before: "Old", after: "New" },
    ]);
  });

  test("append-only concurrent writes retain independent actor attribution", async (t) => {
    const writes = [];
    t.mock.method(EventAudit, "create", async (data) => {
      await new Promise((resolve) => setTimeout(resolve, data.actor === "actor-1" ? 5 : 1));
      writes.push(data);
      return data;
    });

    await Promise.all([
      recordEventAudit({
        actorId: "actor-1",
        eventId: "event-1",
        action: AUDIT_ACTIONS.UPDATED,
        before: { status: "draft" },
        after: { status: "published" },
        fields: ["status"],
      }),
      recordEventAudit({
        actorId: "actor-2",
        eventId: "event-1",
        action: AUDIT_ACTIONS.STATUS_CHANGED,
        before: { status: "published" },
        after: { status: "ongoing" },
        fields: ["status"],
      }),
    ]);

    assert.deepEqual(writes.map((entry) => entry.actor), ["actor-2", "actor-1"]);
    assert.deepEqual(writes.map((entry) => entry.changes[0].after), ["ongoing", "published"]);
  });

  test("allowlist and sanitizer exclude authentication secrets", () => {
    const changes = buildFieldChanges(
      {
        title: "Old",
        status: "draft",
        password: "old-password",
        jwt: "old-jwt",
        otp: "123456",
      },
      {
        title: "New",
        status: "published",
        password: "new-password",
        jwt: "new-jwt",
        otp: "654321",
      },
      ["title", "status", "password", "jwt", "otp"]
    );

    assert.deepEqual(changes.map((entry) => entry.field), ["title", "status"]);
    assert.deepEqual(
      sanitizeAuditValue({
        password: "secret",
        token: "jwt",
        nested: { apiKey: "key", safe: "visible" },
      }),
      {
        nested: { apiKey: "[REDACTED]", safe: "visible" },
        password: "[REDACTED]",
        token: "[REDACTED]",
      }
    );
  });
});

async function invokeHistory(t, { role = "organizer", actorId = "owner", eventOrganizer = "owner" } = {}) {
  const user = {
    _id: actorId,
    id: actorId,
    role,
    isVerified: true,
  };
  t.mock.method(User, "findById", () => ({
    select: async () => user,
  }));
  t.mock.method(Event, "findById", () => ({
    select: async () => ({ _id: "event-1", organizer: eventOrganizer }),
  }));
  t.mock.method(EventAudit, "countDocuments", async () => 1);
  const builder = {
    sort: t.mock.fn(() => builder),
    skip: t.mock.fn(() => builder),
    limit: t.mock.fn(() => builder),
    lean: t.mock.fn(async () => [{
      _id: "audit-1",
      actor: "owner",
      event: "event-1",
      action: AUDIT_ACTIONS.UPDATED,
      timestamp: new Date("2026-01-01T00:00:00Z"),
      changes: [{ field: "title", before: "Old", after: "New" }],
    }]),
  };
  t.mock.method(EventAudit, "find", () => builder);

  const token = jwt.sign({ id: actorId }, process.env.JWT_SECRET);
  return new Promise((resolve) => {
    const req = {
      method: "GET",
      url: "/event-1/audit",
      originalUrl: "/api/events/event-1/audit",
      query: {},
      headers: { authorization: `Bearer ${token}` },
      params: { id: "event-1" },
    };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, data });
      },
    };
    eventsRouter.handle(req, res, (err) => {
      if (err) errorHandler(err, req, res, () => {});
    });
  });
}

describe("Event audit history authorization", () => {
  test("owner can read event history", async (t) => {
    const response = await invokeHistory(t);
    assert.equal(response.status, 200);
    assert.equal(response.data.history[0].actorId, "owner");
    assert.equal(response.data.history[0].eventId, "event-1");
  });

  test("admin can read another organizer's event history", async (t) => {
    const response = await invokeHistory(t, {
      role: "admin",
      actorId: "admin-1",
      eventOrganizer: "owner",
    });
    assert.equal(response.status, 200);
  });

  test("non-owner organizer cannot read event history", async (t) => {
    const response = await invokeHistory(t, {
      actorId: "other-organizer",
      eventOrganizer: "owner",
    });
    assert.equal(response.status, 403);
    assert.match(response.data.message, /Not authorized/);
  });
});
