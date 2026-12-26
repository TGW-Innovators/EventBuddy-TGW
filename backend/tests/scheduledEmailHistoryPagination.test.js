const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-scheduled-email-pagination-secret";

const User = require("../models/User");
const Event = require("../models/Event");
const ScheduledEmail = require("../models/ScheduledEmail");
const emailSchedulerRouter = require("../routes/emailScheduler");
const {
  DEFAULT_SCHEDULED_EMAIL_PAGE_SIZE,
  MAX_SCHEDULED_EMAIL_PAGE_SIZE,
} = emailSchedulerRouter;
const { errorHandler } = require("../utils/errorHandler");

const ORGANIZER_ID = "org-1";
const EVENT_ID = "evt-1";

async function invokeHistory(t, { query = {}, userOverrides = {}, event = defaultEvent() } = {}) {
  const user = {
    _id: ORGANIZER_ID,
    id: ORGANIZER_ID,
    email: "organizer@example.com",
    role: "organizer",
    isVerified: true,
    isActive: true,
    ...userOverrides,
  };
  t.mock.method(User, "findById", () => ({
    select: async () => user,
  }));
  t.mock.method(Event, "findById", async () => event);

  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);

  return new Promise((resolve) => {
    const req = {
      method: "GET",
      url: `/event/${EVENT_ID}`,
      originalUrl: `/api/email-scheduler/event/${EVENT_ID}`,
      params: { eventId: EVENT_ID },
      query,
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
    emailSchedulerRouter.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      }
    });
  });
}

function defaultEvent() {
  return {
    _id: EVENT_ID,
    organizer: { toString: () => ORGANIZER_ID },
  };
}

function mockHistoryQueries(t, { scheduledEmails = [], totalCount = scheduledEmails.length } = {}) {
  const countDocuments = t.mock.method(ScheduledEmail, "countDocuments", async () => totalCount);
  const builder = {
    sort: t.mock.fn(() => builder),
    skip: t.mock.fn(() => builder),
    limit: t.mock.fn(async () => scheduledEmails),
  };
  const find = t.mock.method(ScheduledEmail, "find", () => builder);
  return { countDocuments, find, builder };
}

describe("Scheduled email history pagination (#313)", () => {
  test("uses default page 1 and a bounded page size with a deterministic sort", async (t) => {
    const { builder, find, countDocuments } = mockHistoryQueries(t, {
      scheduledEmails: [{ _id: "mail-1", subject: "Kickoff" }],
      totalCount: 1,
    });

    const res = await invokeHistory(t);

    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.currentPage, 1);
    assert.equal(res.data.limit, DEFAULT_SCHEDULED_EMAIL_PAGE_SIZE);
    assert.equal(res.data.totalCount, 1);
    assert.equal(res.data.totalPages, 1);
    assert.equal(res.data.hasMore, false);
    assert.equal(res.data.count, 1);
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [{ createdAt: -1, _id: -1 }]);
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [DEFAULT_SCHEDULED_EMAIL_PAGE_SIZE]);

    const filter = find.mock.calls[0].arguments[0];
    assert.deepEqual(countDocuments.mock.calls[0].arguments[0], filter);
    assert.equal(filter.event, EVENT_ID);
  });

  test("returns continuation metadata for a multi-page history", async (t) => {
    const page1 = mockHistoryQueries(t, {
      scheduledEmails: [{ _id: "mail-5" }, { _id: "mail-4" }, { _id: "mail-3" }],
      totalCount: 5,
    });

    const res1 = await invokeHistory(t, { query: { page: "1", limit: "3" } });
    assert.equal(res1.status, 200);
    assert.equal(res1.data.currentPage, 1);
    assert.equal(res1.data.totalPages, 2);
    assert.equal(res1.data.totalCount, 5);
    assert.equal(res1.data.hasMore, true);
    assert.deepEqual(page1.builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(page1.builder.limit.mock.calls[0].arguments, [3]);

    t.mock.restoreAll();

    const page2 = mockHistoryQueries(t, {
      scheduledEmails: [{ _id: "mail-2" }, { _id: "mail-1" }],
      totalCount: 5,
    });

    const res2 = await invokeHistory(t, { query: { page: "2", limit: "3" } });
    assert.equal(res2.status, 200);
    assert.equal(res2.data.currentPage, 2);
    assert.equal(res2.data.totalPages, 2);
    assert.equal(res2.data.hasMore, false);
    assert.deepEqual(page2.builder.skip.mock.calls[0].arguments, [3]);
    assert.deepEqual(page2.builder.limit.mock.calls[0].arguments, [3]);
  });

  test("returns an empty page when the event has no scheduled emails", async (t) => {
    mockHistoryQueries(t, { scheduledEmails: [], totalCount: 0 });

    const res = await invokeHistory(t);

    assert.equal(res.status, 200);
    assert.deepEqual(res.data.scheduledEmails, []);
    assert.equal(res.data.totalCount, 0);
    assert.equal(res.data.totalPages, 0);
    assert.equal(res.data.currentPage, 1);
    assert.equal(res.data.hasMore, false);
  });

  test("rejects invalid page and limit parameters", async (t) => {
    mockHistoryQueries(t, { scheduledEmails: [], totalCount: 0 });

    const badPage = await invokeHistory(t, { query: { page: "0" } });
    assert.equal(badPage.status, 400);

    const badLimit = await invokeHistory(t, {
      query: { limit: String(MAX_SCHEDULED_EMAIL_PAGE_SIZE + 1) },
    });
    assert.equal(badLimit.status, 400);
  });

  test("rejects a non-owner organizer", async (t) => {
    mockHistoryQueries(t, { scheduledEmails: [], totalCount: 0 });

    const res = await invokeHistory(t, {
      userOverrides: { _id: "org-other", id: "org-other" },
    });

    assert.equal(res.status, 403);
  });
});
