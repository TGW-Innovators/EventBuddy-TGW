process.env.NODE_ENV = "test";

const {
  test,
  describe,
  before,
  after,
  afterEach,
} = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const Announcement = require("../models/Announcement");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const User = require("../models/User");
const emailService = require("../utils/emailService");
const {
  resolveAnnouncementEmailConcurrency,
  runWithConcurrency,
  sanitizeDeliveryError,
  queueAnnouncementEmailDelivery,
  AnnouncementEmailWorker,
} = require("../utils/announcementEmailSender");
const announcementsRouter = require("../routes/announcements");

const waitFor = async (predicate, { timeoutMs = 2000, intervalMs = 5 } = {}) => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("Timed out waiting for condition.");
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const assertSafePath = (parts) => {
  for (const part of parts) {
    if (FORBIDDEN_KEYS.has(part)) {
      throw new Error(`Forbidden path segment: ${part}`);
    }
  }
};

const findRouteHandler = (method, path) => {
  const layer = announcementsRouter.stack.find(
    ({ route }) =>
      route?.path === path && Boolean(route.methods && route.methods[method])
  );
  assert.ok(
    layer,
    `Expected route ${method.toUpperCase()} ${path} to be registered`
  );
  return layer.route.stack.at(-1).handle;
};

const invokeHandler = (handler, { params = {}, body = {}, user } = {}) => {
  const result = {};
  return new Promise((resolve) => {
    const req = { params, body, user, headers: {} };
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json(data) {
        result.data = data;
        resolve(result);
      },
    };

    Promise.resolve(handler(req, res, (err) => {
      result.error = err;
      resolve(result);
    })).catch((err) => {
      result.error = err;
      resolve(result);
    });
  });
};

describe("Announcement email sender helper", () => {
  test("resolves and clamps ANNOUNCEMENT_EMAIL_CONCURRENCY safely", () => {
    const previous = process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY;

    try {
      delete process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY;
      assert.equal(resolveAnnouncementEmailConcurrency(), 5);
      process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = "3";
      assert.equal(resolveAnnouncementEmailConcurrency(), 3);
      process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = "0";
      assert.equal(resolveAnnouncementEmailConcurrency(), 1);
      process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = "-10";
      assert.equal(resolveAnnouncementEmailConcurrency(), 1);
      process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = "500";
      assert.equal(resolveAnnouncementEmailConcurrency(), 50);
      process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = "not-a-number";
      assert.equal(resolveAnnouncementEmailConcurrency(), 5);

      assert.equal(resolveAnnouncementEmailConcurrency("7"), 7);
      assert.equal(resolveAnnouncementEmailConcurrency(12), 12);
      assert.equal(resolveAnnouncementEmailConcurrency(999), 50);
    } finally {
      if (previous === undefined) delete process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY;
      else process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = previous;
    }
  });

  test("runWithConcurrency bounds concurrency and continues after individual rejections", async () => {
    const items = Array.from({ length: 30 }, (_, index) => index);
    const processed = [];
    let active = 0;
    let peak = 0;

    const results = await runWithConcurrency(items, 3, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await delay(4);
      processed.push(item);
      active -= 1;

      if (item === 5 || item === 17) {
        throw new Error(`worker failure ${item}`);
      }
      return item * 2;
    });

    assert.equal(processed.length, 30);
    assert.equal(new Set(processed).size, 30);
    assert.equal(peak, 3);
    assert.equal(results.length, 30);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[0].value, 0);
    assert.equal(results[5].status, "rejected");
    assert.equal(results[17].status, "rejected");
    assert.equal(
      results.filter((entry) => entry.status === "fulfilled").length,
      28
    );
  });

  test("records partial failures with sanitized errors and deduplicated recipients", async () => {
    const persisted = [];
    const mailCalls = [];
    let active = 0;
    let peak = 0;

    const announcement = { _id: "announcement-1" };
    const event = { title: "Test Event" };
    const recipients = [
      { email: " Alice@Example.com ", name: "Alice" },
      { email: "alice@example.com", name: "Duplicate Alice" },
      { email: "bob@example.com", name: "Bob" },
      { email: "carol@example.com", name: "Carol" },
      { email: "dave@example.com", name: "Dave" },
    ];

    const initial = await queueAnnouncementEmailDelivery({
      announcement,
      event,
      recipients,
      title: "Announcement Title",
      body: "Hello <b>Team</b>",
      concurrency: 2,
      sendMail: async (mail) => {
        mailCalls.push(mail);
        active += 1;
        peak = Math.max(peak, active);
        await delay(10);
        active -= 1;

        if (mail.to === "bob@example.com") {
          throw new Error(
            "SMTP 550 rejected\n    at send (/secret/path.js:1:1)\napi_key=super-secret-token Authorization: Bearer abc.def.ghi"
          );
        }
        if (mail.to === "dave@example.com") {
          throw new Error("Provider timeout token=topsecret");
        }
        return { accepted: true };
      },
      persist: async (state) => {
        persisted.push(state);
      },
    });

    assert.equal(initial.status, "queued");
    assert.equal(initial.concurrencyLimit, 2);
    assert.equal(initial.totalRecipients, 4);
    assert.equal(initial.queuedCount, 4);
    assert.equal(initial.sentCount, 0);
    assert.equal(initial.failedCount, 0);
    assert.equal(initial.startedAt, null);
    assert.equal(initial.completedAt, null);
    assert.equal(initial.errorSummary, "");
    assert.ok(initial.recipients.every((recipient) => recipient.status === "queued"));
    assert.equal(persisted[0].status, "queued");

    const final = await waitFor(() =>
      persisted.find((state) => state.status === "partial_failure")
    );

    assert.equal(final.totalRecipients, 4);
    assert.equal(final.sentCount, 2);
    assert.equal(final.failedCount, 2);
    assert.equal(final.queuedCount, 0);
    assert.ok(final.startedAt instanceof Date);
    assert.ok(final.completedAt instanceof Date);
    assert.match(final.errorSummary, /2 of 4 email deliveries failed/);
    assert.ok(peak <= 2);
    assert.equal(mailCalls.length, 4);
    assert.deepEqual(
      mailCalls.map((mail) => mail.to).sort(),
      [
        "alice@example.com",
        "bob@example.com",
        "carol@example.com",
        "dave@example.com",
      ]
    );
    assert.equal(mailCalls[0].subject, "[Test Event] Announcement Title");
    assert.ok(mailCalls.every((mail) => mail.html.includes("&lt;b&gt;Team&lt;/b&gt;")));
    assert.ok(mailCalls.every((mail) => !mail.html.includes("<b>Team</b>")));

    const bob = final.recipients.find((recipient) => recipient.email === "bob@example.com");
    assert.equal(bob.status, "failed");
    assert.equal(bob.sentAt, null);
    assert.ok(bob.lastError.includes("SMTP 550 rejected"));
    assert.ok(bob.lastError.length <= 500);
    assert.ok(!bob.lastError.includes("\n"));
    assert.ok(!bob.lastError.includes("at send"));
    assert.ok(!bob.lastError.includes("super-secret-token"));
    assert.ok(!bob.lastError.includes("abc.def.ghi"));
    assert.ok(!bob.lastError.includes("topsecret"));

    const dave = final.recipients.find((recipient) => recipient.email === "dave@example.com");
    assert.equal(dave.status, "failed");
    assert.ok(dave.lastError.includes("Provider timeout"));
    assert.ok(!dave.lastError.includes("topsecret"));
    assert.ok(dave.lastError.length <= 500);

    const alice = final.recipients.find((recipient) => recipient.email === "alice@example.com");
    assert.equal(alice.name, "Alice");
    assert.equal(alice.status, "sent");
    assert.equal(alice.lastError, "");
    assert.ok(alice.sentAt instanceof Date);
  });

  test("marks delivery as failed when every provider call fails", async () => {
    const persisted = [];
    const announcement = { _id: "announcement-2" };

    const initial = await queueAnnouncementEmailDelivery({
      announcement,
      event: { title: "Failing Event" },
      recipients: [
        { email: "one@example.com", name: "One" },
        { email: "two@example.com", name: "Two" },
        { email: "three@example.com", name: "Three" },
      ],
      title: "All fail",
      body: "Body",
      concurrency: 2,
      sendMail: async () => {
        throw new Error("Provider unavailable");
      },
      persist: async (state) => {
        persisted.push(state);
      },
    });

    assert.equal(initial.status, "queued");

    const final = await waitFor(() =>
      persisted.find((state) => state.status === "failed")
    );

    assert.equal(final.totalRecipients, 3);
    assert.equal(final.sentCount, 0);
    assert.equal(final.failedCount, 3);
    assert.equal(final.queuedCount, 0);
    assert.ok(final.completedAt instanceof Date);
    assert.match(final.errorSummary, /All 3 email deliveries failed/);
    assert.ok(
      final.recipients.every(
        (recipient) =>
          recipient.status === "failed" &&
          recipient.lastError === "Provider unavailable" &&
          recipient.sentAt === null
      )
    );
  });

  test("handles zero recipients as an immediately completed delivery", async () => {
    const persisted = [];
    let sendCalls = 0;

    const result = await queueAnnouncementEmailDelivery({
      announcement: { _id: "announcement-empty" },
      event: { title: "Empty Event" },
      recipients: [],
      title: "No audience",
      body: "Body",
      concurrency: 3,
      sendMail: async () => {
        sendCalls += 1;
      },
      persist: async (state) => {
        persisted.push(state);
      },
    });

    assert.equal(sendCalls, 0);
    assert.equal(result.status, "completed");
    assert.equal(result.concurrencyLimit, 3);
    assert.equal(result.totalRecipients, 0);
    assert.equal(result.queuedCount, 0);
    assert.equal(result.sentCount, 0);
    assert.equal(result.failedCount, 0);
    assert.ok(result.completedAt instanceof Date);
    assert.equal(result.startedAt, null);
    assert.deepEqual(result.recipients, []);
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].status, "completed");
  });

  test("sanitizes long errors, stack traces, and secrets", () => {
    const raw = [
      "Error: provider rejected request",
      "    at send (/app/utils/emailService.js:123:45)",
      `Authorization: Bearer ${"a".repeat(40)}`,
      "api_key=my-secret-key",
      "https://user:password@example.com/path?token=hidden-token",
      "x".repeat(700),
    ].join("\n");

    const sanitized = sanitizeDeliveryError(raw);

    assert.ok(sanitized.length <= 500);
    assert.ok(!sanitized.includes("\n"));
    assert.ok(!sanitized.includes("at send"));
    assert.ok(!sanitized.includes("a".repeat(20)));
    assert.ok(!sanitized.includes("my-secret-key"));
    assert.ok(!sanitized.includes("password@"));
    assert.ok(!sanitized.includes("hidden-token"));
    assert.ok(sanitized.includes("[REDACTED]"));
    assert.equal(sanitizeDeliveryError({}), "Email delivery failed");
    assert.equal(sanitizeDeliveryError(null), "Email delivery failed");
  });

  test("Announcement schema defines optional emailDelivery defaults and statuses", () => {
    const announcement = new Announcement({
      event: new mongoose.Types.ObjectId(),
      author: new mongoose.Types.ObjectId(),
      title: "Schema test",
      body: "Body",
    });

    assert.equal(announcement.emailDelivery.status, "not_requested");
    assert.equal(announcement.emailDelivery.totalRecipients, 0);
    assert.deepEqual(announcement.emailDelivery.recipients, []);
    assert.deepEqual(
      Announcement.schema.path("emailDelivery.status").enumValues,
      [
        "not_requested",
        "queued",
        "sending",
        "completed",
        "partial_failure",
        "failed",
      ]
    );
    assert.deepEqual(
      Announcement.schema
        .path("emailDelivery.recipients")
        .schema.path("status").enumValues,
      ["queued", "sent", "failed", "skipped"]
    );
  });
});

describe("Announcement email delivery route integration", () => {
  const JWT_SECRET = "test-announcement-email-delivery-secret";
  const postAnnouncementHandler = findRouteHandler("post", "/event/:eventId");

  let originalEventFindById;
  let originalAnnouncementCreate;
  let originalAnnouncementFindOneAndUpdate;
  let originalAnnouncementUpdateOne;
  let originalRegistrationFind;
  let originalSendMailHelper;
  let originalUserFindById;
  let originalAnnouncementFindById;

  before(() => {
    process.env.JWT_SECRET = JWT_SECRET;
    // The route lazily requires the socket module; warm it so this test only
    // measures POST handling and not the one-time module load cost.
    require("../socket");
    originalEventFindById = Event.findById;
    originalAnnouncementCreate = Announcement.create;
    originalAnnouncementFindOneAndUpdate = Announcement.findOneAndUpdate;
    originalAnnouncementUpdateOne = Announcement.updateOne;
    originalRegistrationFind = Registration.find;
    originalSendMailHelper = emailService.sendMailHelper;
    originalUserFindById = User.findById;
    originalAnnouncementFindById = Announcement.findById;
  });

  afterEach(() => {
    Event.findById = originalEventFindById;
    Announcement.create = originalAnnouncementCreate;
    Announcement.findOneAndUpdate = originalAnnouncementFindOneAndUpdate;
    Announcement.updateOne = originalAnnouncementUpdateOne;
    Registration.find = originalRegistrationFind;
    emailService.sendMailHelper = originalSendMailHelper;
    User.findById = originalUserFindById;
    Announcement.findById = originalAnnouncementFindById;
  });

  after(() => {
    if (originalSendMailHelper !== undefined) {
      emailService.sendMailHelper = originalSendMailHelper;
    }
  });

  test("POST /event/:eventId returns queued delivery immediately while sends run in background", async () => {
    const previousConcurrency = process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY;
    process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = "4";

    const eventId = new mongoose.Types.ObjectId();
    const organizerId = new mongoose.Types.ObjectId();
    const savedSnapshots = [];
    let createdDoc = null;
    let releaseSends;
    const sendGate = new Promise((resolve) => {
      releaseSends = resolve;
    });
    let sendCalls = 0;

    const applyDotSet = (target, setObj) => {
      for (const [path, value] of Object.entries(setObj || {})) {
        const parts = path.split(".");
        assertSafePath(parts);
        let cursor = target;
        for (let i = 0; i < parts.length - 1; i += 1) {
          if (!cursor[parts[i]] || typeof cursor[parts[i]] !== "object") {
            cursor[parts[i]] = {};
          }
          cursor = cursor[parts[i]];
        }
        cursor[parts[parts.length - 1]] = value;
      }
    };

    Event.findById = async () => ({
      _id: eventId,
      title: "Test Event",
      organizer: organizerId,
      status: "published",
    });
    Announcement.findOneAndUpdate = async (_filter, update) => {
      if (!createdDoc || createdDoc.emailDelivery?.status !== "queued") {
        return null;
      }
      applyDotSet(createdDoc, update.$set);
      savedSnapshots.push(JSON.parse(JSON.stringify(createdDoc.emailDelivery)));
      return createdDoc;
    };
    Announcement.updateOne = async (filter, update) => {
      if (
        !createdDoc ||
        String(createdDoc._id) !== String(filter._id) ||
        createdDoc.emailDelivery?.processingToken !==
          filter["emailDelivery.processingToken"]
      ) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      applyDotSet(createdDoc, update.$set);
      savedSnapshots.push(JSON.parse(JSON.stringify(createdDoc.emailDelivery)));
      return { matchedCount: 1, modifiedCount: 1 };
    };
    Announcement.create = async (payload) => {
      const doc = {
        _id: new mongoose.Types.ObjectId(),
        ...payload,
        populate: async function () {
          return this;
        },
        save: async function () {
          savedSnapshots.push(JSON.parse(JSON.stringify(this.emailDelivery)));
          return this;
        },
      };
      createdDoc = doc;
      return doc;
    };
    Registration.find = () => ({
      populate: async () => [
        {
          participant: { name: "Alice", email: "alice@example.com" },
          teamMembers: [],
        },
        {
          participant: { name: "Bob", email: "bob@example.com" },
          teamMembers: [],
        },
      ],
    });
    emailService.sendMailHelper = async () => {
      sendCalls += 1;
      await sendGate;
      return { accepted: true };
    };

    try {
      const startedAt = Date.now();
      const result = await invokeHandler(postAnnouncementHandler, {
        params: { eventId: eventId.toString() },
        body: {
          title: "Announcement Title",
          body: "Announcement Body",
          visibleTo: "registered",
          sendEmail: true,
        },
        user: { _id: organizerId, role: "organizer" },
      });
      const elapsedMs = Date.now() - startedAt;

      assert.equal(result.error, undefined);
      assert.equal(result.status, 201);
      assert.ok(elapsedMs < 500, `POST should return promptly, took ${elapsedMs}ms`);
      assert.equal(result.data.success, true);
      assert.deepEqual(result.data.emailDelivery, {
        status: "queued",
        totalRecipients: 2,
        queuedCount: 2,
        concurrencyLimit: 4,
      });
      assert.equal(result.data.announcement.title, "Announcement Title");

      releaseSends();
      await waitFor(() =>
        savedSnapshots.find((snapshot) => snapshot?.status === "completed")
      );

      assert.equal(sendCalls, 2);
      const completed = savedSnapshots.find(
        (snapshot) => snapshot?.status === "completed"
      );
      assert.equal(completed.sentCount, 2);
      assert.equal(completed.failedCount, 0);
      assert.equal(completed.queuedCount, 0);
      assert.ok(completed.completedAt);
    } finally {
      releaseSends();
      if (previousConcurrency === undefined) {
        delete process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY;
      } else {
        process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY = previousConcurrency;
      }
    }
  });

  test("GET /:announcementId/email-delivery enforces auth and event ownership and returns 404 when missing", async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const otherOrganizerId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId();
    const participantId = new mongoose.Types.ObjectId();
    const eventId = new mongoose.Types.ObjectId();
    const announcementId = new mongoose.Types.ObjectId();
    const missingAnnouncementId = new mongoose.Types.ObjectId();

    const users = new Map([
      [ownerId.toString(), { _id: ownerId, role: "organizer", isVerified: true }],
      [
        otherOrganizerId.toString(),
        { _id: otherOrganizerId, role: "organizer", isVerified: true },
      ],
      [adminId.toString(), { _id: adminId, role: "admin", isVerified: true }],
      [participantId.toString(), { _id: participantId, role: "participant", isVerified: true }],
    ]);

    const deliveryState = {
      status: "partial_failure",
      concurrencyLimit: 5,
      totalRecipients: 2,
      queuedCount: 0,
      sentCount: 1,
      failedCount: 1,
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
      completedAt: new Date("2026-01-01T00:00:05.000Z"),
      errorSummary: "1 of 2 email deliveries failed. First error: SMTP timeout",
      recipients: [
        {
          email: "ok@example.com",
          name: "Ok",
          status: "sent",
          lastError: "",
          sentAt: new Date("2026-01-01T00:00:02.000Z"),
        },
        {
          email: "bad@example.com",
          name: "Bad",
          status: "failed",
          lastError: "SMTP timeout",
          sentAt: null,
        },
      ],
    };

    User.findById = (id) => ({
      select: async () => users.get(String(id)) || null,
    });

    Announcement.findById = (id) => ({
      populate: async () => {
        if (String(id) !== announcementId.toString()) return null;
        return {
          _id: announcementId,
          event: { _id: eventId, organizer: ownerId },
          emailDelivery: deliveryState,
        };
      },
    });

    const app = express();
    app.use(express.json());
    app.use("/api/announcements", announcementsRouter);
    app.use((err, req, res, next) => {
      res.status(err.statusCode || 500).json({
        success: false,
        message: err.message,
      });
    });

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const tokenFor = (user) =>
      jwt.sign({ id: user._id.toString(), role: user.role }, JWT_SECRET, {
        expiresIn: "1h",
      });

    try {
      const unauthenticated = await fetch(
        `${baseUrl}/api/announcements/${announcementId}/email-delivery`
      );
      assert.equal(unauthenticated.status, 401);

      const participant = await fetch(
        `${baseUrl}/api/announcements/${announcementId}/email-delivery`,
        {
          headers: {
            Authorization: `Bearer ${tokenFor(users.get(participantId.toString()))}`,
          },
        }
      );
      assert.equal(participant.status, 403);

      const otherOrganizer = await fetch(
        `${baseUrl}/api/announcements/${announcementId}/email-delivery`,
        {
          headers: {
            Authorization: `Bearer ${tokenFor(
              users.get(otherOrganizerId.toString())
            )}`,
          },
        }
      );
      assert.equal(otherOrganizer.status, 403);

      const missing = await fetch(
        `${baseUrl}/api/announcements/${missingAnnouncementId}/email-delivery`,
        {
          headers: {
            Authorization: `Bearer ${tokenFor(users.get(ownerId.toString()))}`,
          },
        }
      );
      assert.equal(missing.status, 404);
      const missingBody = await missing.json();
      assert.match(missingBody.message, /Announcement not found/);

      const owner = await fetch(
        `${baseUrl}/api/announcements/${announcementId}/email-delivery`,
        {
          headers: {
            Authorization: `Bearer ${tokenFor(users.get(ownerId.toString()))}`,
          },
        }
      );
      assert.equal(owner.status, 200);
      const ownerBody = await owner.json();
      assert.equal(ownerBody.success, true);
      assert.equal(ownerBody.emailDelivery.status, "partial_failure");
      assert.equal(ownerBody.emailDelivery.sentCount, 1);
      assert.equal(ownerBody.emailDelivery.failedCount, 1);
      assert.equal(ownerBody.emailDelivery.recipients.length, 2);

      const admin = await fetch(
        `${baseUrl}/api/announcements/${announcementId}/email-delivery`,
        {
          headers: {
            Authorization: `Bearer ${tokenFor(users.get(adminId.toString()))}`,
          },
        }
      );
      assert.equal(admin.status, 200);
      const adminBody = await admin.json();
      assert.equal(adminBody.success, true);
      assert.equal(adminBody.emailDelivery.status, "partial_failure");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("AnnouncementEmailWorker durable recovery", () => {
  const originalFindOneAndUpdate = Announcement.findOneAndUpdate;
  const originalUpdateOne = Announcement.updateOne;
  const originalEventFindById = Event.findById;

  function getNested(obj, path) {
    return path.split(".").reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
  }

  function setNested(obj, path, value) {
    const parts = path.split(".");
    assertSafePath(parts);
    let target = obj;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!target[parts[i]] || typeof target[parts[i]] !== "object") {
        target[parts[i]] = {};
      }
      target = target[parts[i]];
    }
    target[parts[parts.length - 1]] = value;
  }

  function matchesFilter(doc, filter) {
    return Object.entries(filter).every(([key, expected]) => {
      if (key === "$or") return expected.some((clause) => matchesFilter(doc, clause));
      if (key === "$and") return expected.every((clause) => matchesFilter(doc, clause));
      const actual = getNested(doc, key);
      if (expected && typeof expected === "object" && !(expected instanceof Date)) {
        return Object.entries(expected).every(([op, val]) => {
          if (op === "$lte") return actual != null && new Date(actual).getTime() <= new Date(val).getTime();
          if (op === "$exists") return (actual !== undefined) === val;
          return false;
        });
      }
      if (expected === null) return actual == null;
      return String(actual) === String(expected);
    });
  }

  afterEach(() => {
    Announcement.findOneAndUpdate = originalFindOneAndUpdate;
    Announcement.updateOne = originalUpdateOne;
    Event.findById = originalEventFindById;
  });

  test("resumes queued announcement emails after restart", async () => {
    const docs = [
      {
        _id: "ann-queued-1",
        event: "evt-1",
        title: "Doors Open",
        body: "Welcome everyone!",
        createdAt: new Date("2026-12-28T10:00:00Z"),
        emailDelivery: {
          status: "queued",
          concurrencyLimit: 2,
          totalRecipients: 2,
          queuedCount: 2,
          sentCount: 0,
          failedCount: 0,
          startedAt: null,
          completedAt: null,
          errorSummary: "",
          processingToken: null,
          processingClaimedAt: null,
          processingLeaseUntil: null,
          recipients: [
            { email: "a@example.com", name: "Alice", status: "queued", lastError: "", sentAt: null },
            { email: "b@example.com", name: "Bob", status: "queued", lastError: "", sentAt: null },
          ],
        },
      },
    ];

    Announcement.findOneAndUpdate = async (filter, update) => {
      const doc = docs.find((d) => matchesFilter(d, filter));
      if (!doc) return null;
      for (const [k, v] of Object.entries(update.$set || {})) setNested(doc, k, v);
      return doc;
    };
    Announcement.updateOne = async (filter, update) => {
      const doc = docs.find((d) => matchesFilter(d, filter));
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      for (const [k, v] of Object.entries(update.$set || {})) setNested(doc, k, v);
      return { matchedCount: 1, modifiedCount: 1 };
    };
    Event.findById = () => ({ select: async () => ({ _id: "evt-1", title: "Winter Hack" }) });

    const sentTo = [];
    const worker = new AnnouncementEmailWorker({
      autoStart: false,
      autoDrain: false,
      sendMail: async (mail) => {
        sentTo.push(mail.to);
      },
    });

    const result = await worker.processNext(new Date("2026-12-28T10:05:00Z"));
    assert.equal(result.claimed, true);
    assert.equal(result.recovered, true);
    assert.equal(result.status, "completed");
    assert.deepEqual(sentTo.sort(), ["a@example.com", "b@example.com"]);
    assert.equal(docs[0].emailDelivery.status, "completed");
    assert.equal(docs[0].emailDelivery.sentCount, 2);
    assert.equal(docs[0].emailDelivery.queuedCount, 0);
    assert.equal(docs[0].emailDelivery.processingToken, null);
    assert.equal(docs[0].emailDelivery.processingLeaseUntil, null);
  });

  test("reclaims expired sending lease without re-sending already settled recipients", async () => {
    const now = new Date("2026-12-28T12:00:00Z");
    const docs = [
      {
        _id: "ann-stale-1",
        event: "evt-1",
        title: "Schedule Update",
        body: "Starts at 2 PM",
        createdAt: new Date("2026-12-28T11:00:00Z"),
        emailDelivery: {
          status: "sending",
          concurrencyLimit: 2,
          totalRecipients: 5,
          queuedCount: 2,
          sentCount: 1,
          failedCount: 1,
          startedAt: new Date("2026-12-28T11:00:05Z"),
          completedAt: null,
          errorSummary: "",
          processingToken: "crashed-worker-token",
          processingClaimedAt: new Date("2026-12-28T11:00:05Z"),
          processingLeaseUntil: new Date("2026-12-28T11:05:05Z"),
          recipients: [
            { email: "already@example.com", name: "Already", status: "sent", lastError: "", sentAt: new Date("2026-12-28T11:00:10Z") },
            { email: "failed@example.com", name: "Failed", status: "failed", lastError: "SMTP 550", sentAt: null },
            { email: "skipped@example.com", name: "Skipped", status: "skipped", lastError: "", sentAt: null },
            { email: "opted-out@example.com", name: "Opted out", status: "queued", lastError: "", sentAt: null },
            { email: "remaining@example.com", name: "Remaining", status: "queued", lastError: "", sentAt: null },
          ],
        },
      },
    ];

    Announcement.findOneAndUpdate = async (filter, update) => {
      const doc = docs.find((d) => matchesFilter(d, filter));
      if (!doc) return null;
      for (const [k, v] of Object.entries(update.$set || {})) setNested(doc, k, v);
      return doc;
    };
    Announcement.updateOne = async (filter, update) => {
      const doc = docs.find((d) => matchesFilter(d, filter));
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      for (const [k, v] of Object.entries(update.$set || {})) setNested(doc, k, v);
      return { matchedCount: 1, modifiedCount: 1 };
    };
    Event.findById = () => ({ select: async () => ({ _id: "evt-1", title: "Winter Hack" }) });

    const sentTo = [];
    const worker = new AnnouncementEmailWorker({
      autoStart: false,
      autoDrain: false,
      sendMail: async (mail) => {
        assert.equal(mail.allowUnsubscribe, true);
        sentTo.push(mail.to);
        if (mail.to === "opted-out@example.com") return { skipped: true };
      },
    });

    const result = await worker.processNext(now);
    assert.equal(result.claimed, true);
    assert.equal(result.status, "partial_failure");
    assert.deepEqual(sentTo.sort(), ["opted-out@example.com", "remaining@example.com"]);
    const skipped = docs[0].emailDelivery.recipients.filter(({ status }) => status === "skipped");
    assert.deepEqual(skipped.map(({ email }) => email).sort(), ["opted-out@example.com", "skipped@example.com"]);
    assert.ok(skipped.every(({ sentAt }) => sentAt === null));
    assert.equal(docs[0].emailDelivery.sentCount, 2);
    assert.equal(docs[0].emailDelivery.failedCount, 1);
    assert.equal(docs[0].emailDelivery.queuedCount, 0);
    assert.equal(docs[0].emailDelivery.processingToken, null);
  });

  test("does not reclaim an active sending lease and fences stale worker writes", async () => {
    const now = new Date("2026-12-28T12:00:00Z");
    const doc = {
      _id: "ann-active-1",
      event: "evt-1",
      title: "Active Job",
      body: "Body",
      createdAt: new Date("2026-12-28T11:59:00Z"),
      emailDelivery: {
        status: "sending",
        concurrencyLimit: 2,
        totalRecipients: 1,
        queuedCount: 1,
        sentCount: 0,
        failedCount: 0,
        startedAt: now,
        completedAt: null,
        errorSummary: "",
        processingToken: "owner-token",
        processingClaimedAt: now,
        processingLeaseUntil: new Date(now.getTime() + 60_000),
        recipients: [
          { email: "one@example.com", name: "One", status: "queued", lastError: "", sentAt: null },
        ],
      },
    };
    const docs = [doc];

    Announcement.findOneAndUpdate = async (filter, update) => {
      const match = docs.find((d) => matchesFilter(d, filter));
      if (!match) return null;
      for (const [k, v] of Object.entries(update.$set || {})) setNested(match, k, v);
      return match;
    };
    Announcement.updateOne = async (filter, update) => {
      const match = docs.find((d) => matchesFilter(d, filter));
      if (!match) return { matchedCount: 0, modifiedCount: 0 };
      for (const [k, v] of Object.entries(update.$set || {})) setNested(match, k, v);
      return { matchedCount: 1, modifiedCount: 1 };
    };
    Event.findById = () => ({ select: async () => ({ _id: "evt-1", title: "Winter Hack" }) });

    const worker = new AnnouncementEmailWorker({
      autoStart: false,
      autoDrain: false,
      sendMail: async () => {},
    });

    const skipped = await worker.processNext(now);
    assert.equal(skipped.claimed, false);
    assert.equal(doc.emailDelivery.processingToken, "owner-token");

    // Stale worker with wrong token cannot overwrite the active owner's state
    const staleResult = await worker.processClaimed(doc, "stale-token");
    assert.equal(staleResult.recovered, false);
    assert.equal(staleResult.reason, "lease_lost");
    assert.equal(doc.emailDelivery.processingToken, "owner-token");
    assert.equal(doc.emailDelivery.status, "sending");
  });
});

