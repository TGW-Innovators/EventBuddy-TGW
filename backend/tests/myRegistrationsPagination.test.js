const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-registrations-pagination-secret";

const User = require("../models/User");
const Registration = require("../models/Registration");
const registrationsRouter = require("../routes/registrations");
const {
  DEFAULT_REGISTRATIONS_PAGE_SIZE,
  MAX_REGISTRATIONS_PAGE_SIZE,
} = registrationsRouter;
const { errorHandler } = require("../utils/errorHandler");

async function invokeMyRegistrations(t, { query = {}, userOverrides = {} } = {}) {
  const user = {
    _id: "user-leader-1",
    id: "user-leader-1",
    email: "participant@example.com",
    role: "participant",
    isVerified: true,
    isActive: true,
    ...userOverrides,
  };
  t.mock.method(User, "findById", () => ({
    select: async () => user,
  }));

  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);

  return new Promise((resolve) => {
    const req = {
      method: "GET",
      url: "/my-registrations",
      originalUrl: "/api/registrations/my-registrations",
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
    registrationsRouter.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      }
    });
  });
}

function mockRegistrationQueries(t, { registrations = [], totalCount = registrations.length } = {}) {
  const countDocuments = t.mock.method(Registration, "countDocuments", async () => totalCount);
  const builder = {
    populate: t.mock.fn(() => builder),
    sort: t.mock.fn(() => builder),
    skip: t.mock.fn(() => builder),
    limit: t.mock.fn(async () => registrations),
  };
  const find = t.mock.method(Registration, "find", () => builder);
  return { countDocuments, find, builder };
}

describe("Participant registration history pagination (#325)", () => {
  test("uses default page 1 and bounded page size with deterministic tie-breaker sort", async (t) => {
    const { builder, find, countDocuments } = mockRegistrationQueries(t, {
      registrations: [{ _id: "reg-1", status: "registered" }],
      totalCount: 1,
    });

    const res = await invokeMyRegistrations(t);

    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.currentPage, 1);
    assert.equal(res.data.limit, DEFAULT_REGISTRATIONS_PAGE_SIZE);
    assert.equal(res.data.totalCount, 1);
    assert.equal(res.data.totalPages, 1);
    assert.equal(res.data.hasMore, false);
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [{ registeredAt: -1, _id: -1 }]);
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [DEFAULT_REGISTRATIONS_PAGE_SIZE]);

    const filter = find.mock.calls[0].arguments[0];
    assert.deepEqual(countDocuments.mock.calls[0].arguments[0], filter);
    assert.deepEqual(filter.status, { $ne: "cancelled" });
    assert.deepEqual(filter.$or[0], { participant: "user-leader-1" });
    assert.deepEqual(filter.$or[1].teamMembers.$elemMatch.status, "accepted");
  });

  test("handles multi-page registration history with hasMore metadata", async (t) => {
    const page1Mock = mockRegistrationQueries(t, {
      registrations: [{ _id: "reg-5" }, { _id: "reg-4" }, { _id: "reg-3" }],
      totalCount: 5,
    });

    const res1 = await invokeMyRegistrations(t, { query: { page: "1", limit: "3" } });
    assert.equal(res1.status, 200);
    assert.equal(res1.data.currentPage, 1);
    assert.equal(res1.data.totalPages, 2);
    assert.equal(res1.data.totalCount, 5);
    assert.equal(res1.data.hasMore, true);
    assert.deepEqual(page1Mock.builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(page1Mock.builder.limit.mock.calls[0].arguments, [3]);

    t.mock.restoreAll();

    const page2Mock = mockRegistrationQueries(t, {
      registrations: [{ _id: "reg-2" }, { _id: "reg-1" }],
      totalCount: 5,
    });

    const res2 = await invokeMyRegistrations(t, { query: { page: "2", limit: "3" } });
    assert.equal(res2.status, 200);
    assert.equal(res2.data.currentPage, 2);
    assert.equal(res2.data.totalPages, 2);
    assert.equal(res2.data.hasMore, false);
    assert.deepEqual(page2Mock.builder.skip.mock.calls[0].arguments, [3]);
    assert.deepEqual(page2Mock.builder.limit.mock.calls[0].arguments, [3]);
  });

  test("handles empty registration history cleanly", async (t) => {
    mockRegistrationQueries(t, { registrations: [], totalCount: 0 });

    const res = await invokeMyRegistrations(t);

    assert.equal(res.status, 200);
    assert.deepEqual(res.data.registrations, []);
    assert.equal(res.data.totalCount, 0);
    assert.equal(res.data.totalPages, 0);
    assert.equal(res.data.currentPage, 1);
    assert.equal(res.data.hasMore, false);
  });

  test("rejects invalid page and limit parameters", async (t) => {
    mockRegistrationQueries(t, { registrations: [], totalCount: 0 });

    const badPage = await invokeMyRegistrations(t, { query: { page: "0" } });
    assert.equal(badPage.status, 400);

    const badLimit = await invokeMyRegistrations(t, {
      query: { limit: String(MAX_REGISTRATIONS_PAGE_SIZE + 1) },
    });
    assert.equal(badLimit.status, 400);
  });
});
