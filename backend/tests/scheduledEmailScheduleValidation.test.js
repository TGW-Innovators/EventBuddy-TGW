const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-scheduled-email-validation-secret";

const User = require("../models/User");
const Event = require("../models/Event");
const ScheduledEmail = require("../models/ScheduledEmail");
const { createEmailSchedulerRouter } = require("../routes/emailScheduler");
const { errorHandler } = require("../utils/errorHandler");

const ORGANIZER_ID = new mongoose.Types.ObjectId().toString();
const EVENT_ID = new mongoose.Types.ObjectId().toString();
const EMAIL_ID = new mongoose.Types.ObjectId().toString();
const FIXED_NOW_MS = Date.parse("2026-06-15T12:00:00.000Z");

function mockAuthAndEvent(t) {
  const user = {
    _id: ORGANIZER_ID,
    id: ORGANIZER_ID,
    email: "organizer@example.com",
    role: "organizer",
    isVerified: true,
    isActive: true,
  };
  t.mock.method(User, "findById", () => ({
    select: async () => user,
  }));
  t.mock.method(Event, "findById", async () => ({
    _id: EVENT_ID,
    organizer: { toString: () => ORGANIZER_ID },
  }));
  return jwt.sign({ id: user._id }, process.env.JWT_SECRET);
}

function invokeRouter(router, token, { method, url, body }) {
  return new Promise((resolve) => {
    const req = {
      method,
      url,
      originalUrl: `/api/email-scheduler${url}`,
      params: {},
      query: {},
      body,
      headers: {
        authorization: `Bearer ${token}`,
      },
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
    router.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      }
    });
  });
}

function buildStoredScheduledEmail(overrides = {}) {
  return new ScheduledEmail({
    _id: EMAIL_ID,
    event: EVENT_ID,
    organizer: ORGANIZER_ID,
    subject: "Stored subject",
    htmlContent: "<p>Stored body</p>",
    targetAudience: "all_registered",
    customRecipients: [],
    scheduledAt: new Date(FIXED_NOW_MS + 60 * 60 * 1000),
    status: "scheduled",
    ...overrides,
  });
}

describe("Scheduled email scheduledAt validation (#377)", () => {
  describe("POST /api/email-scheduler/event/:eventId (create)", () => {
    test("rejects past timestamps and does not create a record", async (t) => {
      const token = mockAuthAndEvent(t);
      const createMock = t.mock.method(ScheduledEmail, "create", async () => {
        throw new Error("ScheduledEmail.create should not be called");
      });
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      for (const scheduledAt of [
        new Date(FIXED_NOW_MS - 1).toISOString(),
        new Date(FIXED_NOW_MS - 60 * 60 * 1000).toISOString(),
        FIXED_NOW_MS - 1,
        0,
      ]) {
        const res = await invokeRouter(router, token, {
          method: "POST",
          url: `/event/${EVENT_ID}`,
          body: {
            subject: "Event Reminder",
            htmlContent: "<p>Hello</p>",
            scheduledAt,
          },
        });
        assert.equal(res.status, 400, `expected 400 for ${String(scheduledAt)}`);
        assert.equal(res.data.message, "Scheduled date must be in the future.");
      }
      assert.equal(createMock.mock.callCount(), 0);
    });

    test("rejects timestamps at the exact present clock boundary", async (t) => {
      const token = mockAuthAndEvent(t);
      const createMock = t.mock.method(ScheduledEmail, "create", async () => {
        throw new Error("ScheduledEmail.create should not be called");
      });
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      for (const scheduledAt of [new Date(FIXED_NOW_MS).toISOString(), FIXED_NOW_MS]) {
        const res = await invokeRouter(router, token, {
          method: "POST",
          url: `/event/${EVENT_ID}`,
          body: {
            subject: "Boundary check",
            htmlContent: "<p>Now</p>",
            scheduledAt,
          },
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.message, "Scheduled date must be in the future.");
      }
      assert.equal(createMock.mock.callCount(), 0);
    });

    test("accepts timestamps strictly in the future and stores a finite Date", async (t) => {
      const token = mockAuthAndEvent(t);
      let savedPayload = null;
      const createMock = t.mock.method(ScheduledEmail, "create", async (payload) => {
        savedPayload = payload;
        return { _id: EMAIL_ID, ...payload };
      });
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      const oneMsAhead = new Date(FIXED_NOW_MS + 1);
      const res = await invokeRouter(router, token, {
        method: "POST",
        url: `/event/${EVENT_ID}`,
        body: {
          subject: "Future Campaign",
          htmlContent: "<p>See you soon</p>",
          scheduledAt: oneMsAhead.toISOString(),
        },
      });

      assert.equal(res.status, 201);
      assert.equal(res.data.success, true);
      assert.equal(createMock.mock.callCount(), 1);
      assert.ok(savedPayload.scheduledAt instanceof Date);
      assert.equal(savedPayload.scheduledAt.getTime(), oneMsAhead.getTime());
    });

    test("rejects missing scheduledAt values", async (t) => {
      const token = mockAuthAndEvent(t);
      const createMock = t.mock.method(ScheduledEmail, "create", async () => {
        throw new Error("ScheduledEmail.create should not be called");
      });
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      for (const scheduledAt of [undefined, null, "", "   "]) {
        const res = await invokeRouter(router, token, {
          method: "POST",
          url: `/event/${EVENT_ID}`,
          body: {
            subject: "Missing date",
            htmlContent: "<p>Body</p>",
            scheduledAt,
          },
        });
        assert.equal(res.status, 400, `expected 400 for ${String(scheduledAt)}`);
        assert.equal(res.data.message, "Subject, HTML content, and scheduled date are required.");
      }
      assert.equal(createMock.mock.callCount(), 0);
    });

    test("rejects malformed scheduledAt values", async (t) => {
      const token = mockAuthAndEvent(t);
      const createMock = t.mock.method(ScheduledEmail, "create", async () => {
        throw new Error("ScheduledEmail.create should not be called");
      });
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      for (const scheduledAt of [
        "tomorrow",
        "not-a-date",
        "2026-13-45T99:99:99Z",
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        true,
        false,
        {},
        [],
        [2027],
        new Date("invalid"),
      ]) {
        const res = await invokeRouter(router, token, {
          method: "POST",
          url: `/event/${EVENT_ID}`,
          body: {
            subject: "Malformed date",
            htmlContent: "<p>Body</p>",
            scheduledAt,
          },
        });
        assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(scheduledAt)}`);
        assert.equal(res.data.message, "Scheduled date must be a valid date.");
      }
      assert.equal(createMock.mock.callCount(), 0);
    });

    test("evaluates the injected clock on each request", async (t) => {
      const token = mockAuthAndEvent(t);
      t.mock.method(ScheduledEmail, "create", async (payload) => ({ _id: EMAIL_ID, ...payload }));

      let currentNow = FIXED_NOW_MS;
      const router = createEmailSchedulerRouter({ clock: () => new Date(currentNow) });
      const target = new Date(FIXED_NOW_MS + 10_000).toISOString();

      const first = await invokeRouter(router, token, {
        method: "POST",
        url: `/event/${EVENT_ID}`,
        body: { subject: "Tick 1", htmlContent: "<p>Body</p>", scheduledAt: target },
      });
      assert.equal(first.status, 201);

      currentNow = FIXED_NOW_MS + 10_000;
      const second = await invokeRouter(router, token, {
        method: "POST",
        url: `/event/${EVENT_ID}`,
        body: { subject: "Tick 2", htmlContent: "<p>Body</p>", scheduledAt: target },
      });
      assert.equal(second.status, 400);
      assert.equal(second.data.message, "Scheduled date must be in the future.");
    });
  });

  describe("PUT /api/email-scheduler/:id (edit)", () => {
    test("rejects past and present-boundary scheduledAt values without persisting", async (t) => {
      const token = mockAuthAndEvent(t);
      t.mock.method(ScheduledEmail, "findById", async () => buildStoredScheduledEmail());
      const findOneAndUpdateMock = t.mock.method(ScheduledEmail, "findOneAndUpdate", async () => {
        throw new Error("Should not persist rejected edit");
      });
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      for (const scheduledAt of [
        new Date(FIXED_NOW_MS - 1).toISOString(),
        new Date(FIXED_NOW_MS).toISOString(),
        FIXED_NOW_MS,
      ]) {
        const res = await invokeRouter(router, token, {
          method: "PUT",
          url: `/${EMAIL_ID}`,
          body: { scheduledAt },
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.message, "Scheduled date must be in the future.");
      }
      assert.equal(findOneAndUpdateMock.mock.callCount(), 0);
    });

    test("rejects missing and malformed scheduledAt values with the same errors as create", async (t) => {
      const token = mockAuthAndEvent(t);
      t.mock.method(ScheduledEmail, "findById", async () => buildStoredScheduledEmail());
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      for (const scheduledAt of ["", "   ", null]) {
        const res = await invokeRouter(router, token, {
          method: "PUT",
          url: `/${EMAIL_ID}`,
          body: { scheduledAt },
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.message, "Subject, HTML content, and scheduled date are required.");
      }

      for (const scheduledAt of ["tomorrow", "not-a-date", false, {}, Number.NaN]) {
        const res = await invokeRouter(router, token, {
          method: "PUT",
          url: `/${EMAIL_ID}`,
          body: { scheduledAt },
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.message, "Scheduled date must be a valid date.");
      }
    });

    test("accepts a future scheduledAt and allows editing content on an already-overdue record when scheduledAt is omitted", async (t) => {
      const token = mockAuthAndEvent(t);
      const overdue = new Date(FIXED_NOW_MS - 30 * 60 * 1000);
      const later = new Date(FIXED_NOW_MS + 1);

      t.mock.method(ScheduledEmail, "findById", async () =>
        buildStoredScheduledEmail({ scheduledAt: overdue })
      );
      t.mock.method(ScheduledEmail, "findOneAndUpdate", async (_filter, update) => ({
        _id: EMAIL_ID,
        ...update.$set,
      }));
      const router = createEmailSchedulerRouter({ clock: () => new Date(FIXED_NOW_MS) });

      const contentOnly = await invokeRouter(router, token, {
        method: "PUT",
        url: `/${EMAIL_ID}`,
        body: { subject: "Corrected subject" },
      });
      assert.equal(contentOnly.status, 200);
      assert.equal(contentOnly.data.scheduledEmail.subject, "Corrected subject");

      const rescheduled = await invokeRouter(router, token, {
        method: "PUT",
        url: `/${EMAIL_ID}`,
        body: { scheduledAt: later.toISOString() },
      });
      assert.equal(rescheduled.status, 200);
      assert.equal(rescheduled.data.scheduledEmail.scheduledAt.getTime(), later.getTime());
    });
  });

  describe("POST /api/email-scheduler/:id/send-now", () => {
    test("reports when every selected recipient opted out", async (t) => {
      const token = mockAuthAndEvent(t);
      t.mock.method(ScheduledEmail, "findById", async () => buildStoredScheduledEmail());
      const errorLog = "All selected recipients opted out of optional emails.";
      const router = createEmailSchedulerRouter({
        dispatchScheduledEmail: async () => ({
          claimed: true,
          completed: true,
          noRecipients: true,
          scheduledEmail: { status: "no_recipients", errorLog },
        }),
      });

      const res = await invokeRouter(router, token, {
        method: "POST",
        url: `/${EMAIL_ID}/send-now`,
      });

      assert.equal(res.status, 200);
      assert.equal(res.data.message, errorLog);
      assert.equal(res.data.scheduledEmail.status, "no_recipients");
    });

    test("remains the explicit immediate-dispatch route", async (t) => {
      const token = mockAuthAndEvent(t);
      const stored = buildStoredScheduledEmail({
        scheduledAt: new Date(FIXED_NOW_MS + 60 * 60 * 1000),
      });
      t.mock.method(ScheduledEmail, "findById", async () => stored);

      const calls = [];
      const router = createEmailSchedulerRouter({
        clock: () => new Date(FIXED_NOW_MS),
        dispatchScheduledEmail: async (id, opts) => {
          calls.push({ id: id.toString(), opts });
          return {
            claimed: true,
            completed: true,
            noRecipients: false,
            scheduledEmail: { _id: id, status: "sent", sentCount: 2, failedCount: 0 },
          };
        },
      });

      const res = await invokeRouter(router, token, {
        method: "POST",
        url: `/${EMAIL_ID}/send-now`,
      });

      assert.equal(res.status, 200);
      assert.equal(res.data.success, true);
      assert.equal(res.data.scheduledEmail.status, "sent");
      assert.deepEqual(calls, [{ id: EMAIL_ID, opts: { source: "manual" } }]);
    });
  });
});
