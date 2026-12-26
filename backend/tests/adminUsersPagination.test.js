const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-admin-users-pagination-secret";

const User = require("../models/User");
const adminRouter = require("../routes/admin");
const {
  DEFAULT_ADMIN_USERS_PAGE_SIZE,
  MAX_ADMIN_USERS_PAGE_SIZE,
  ADMIN_USER_LIST_FIELDS,
} = adminRouter;
const { errorHandler } = require("../utils/errorHandler");

async function invokeAdminUsers(t, { query = {}, userOverrides = {}, token } = {}) {
  const user = {
    _id: "admin-1",
    id: "admin-1",
    email: "admin@example.com",
    role: "admin",
    isVerified: true,
    isActive: true,
    ...userOverrides,
  };
  t.mock.method(User, "findById", () => ({
    select: async () => user,
  }));

  const authToken = token === undefined
    ? jwt.sign({ id: user._id }, process.env.JWT_SECRET)
    : token;

  return new Promise((resolve) => {
    const req = {
      method: "GET",
      url: "/users",
      originalUrl: "/api/admin/users",
      query,
      headers: authToken ? { authorization: `Bearer ${authToken}` } : {},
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
    adminRouter.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      }
    });
  });
}

function mockUserQueries(t, { users = [], totalCount = users.length } = {}) {
  const countDocuments = t.mock.method(User, "countDocuments", async () => totalCount);
  const builder = {
    select: t.mock.fn(() => builder),
    sort: t.mock.fn(() => builder),
    skip: t.mock.fn(() => builder),
    limit: t.mock.fn(async () => users),
  };
  const find = t.mock.method(User, "find", () => builder);
  return { countDocuments, find, builder };
}

describe("Admin user directory pagination and filters (#312)", () => {
  test("returns a bounded default page with minimized fields", async (t) => {
    const { builder, find, countDocuments } = mockUserQueries(t, {
      users: [{ _id: "u1", name: "Ada", email: "ada@example.com", role: "participant" }],
      totalCount: 1,
    });

    const res = await invokeAdminUsers(t);

    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.currentPage, 1);
    assert.equal(res.data.limit, DEFAULT_ADMIN_USERS_PAGE_SIZE);
    assert.equal(res.data.totalCount, 1);
    assert.equal(res.data.hasMore, false);
    assert.deepEqual(builder.select.mock.calls[0].arguments, [ADMIN_USER_LIST_FIELDS]);
    assert.equal(ADMIN_USER_LIST_FIELDS.includes("password"), false);
    assert.equal(ADMIN_USER_LIST_FIELDS.includes("otp"), false);
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [{ createdAt: -1, _id: -1 }]);
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [DEFAULT_ADMIN_USERS_PAGE_SIZE]);
    assert.deepEqual(find.mock.calls[0].arguments[0], {});
    assert.deepEqual(countDocuments.mock.calls[0].arguments[0], {});
  });

  test("applies search and role filters and pages through remaining users", async (t) => {
    const page1 = mockUserQueries(t, {
      users: [{ _id: "u3" }, { _id: "u2" }],
      totalCount: 3,
    });

    const res1 = await invokeAdminUsers(t, {
      query: { page: "1", limit: "2", q: "  Ada.Admin+  ", role: "admin" },
    });

    assert.equal(res1.status, 200);
    assert.equal(res1.data.hasMore, true);
    assert.equal(res1.data.totalPages, 2);
    const filter = page1.find.mock.calls[0].arguments[0];
    assert.equal(filter.role, "admin");
    assert.equal(filter.$or[0].name.source, "Ada\\.Admin\\+");
    assert.equal(filter.$or[1].email.flags, "i");
    assert.deepEqual(page1.builder.limit.mock.calls[0].arguments, [2]);

    t.mock.restoreAll();

    const page2 = mockUserQueries(t, {
      users: [{ _id: "u1" }],
      totalCount: 3,
    });
    const res2 = await invokeAdminUsers(t, {
      query: { page: "2", limit: "2", q: "Ada", role: "admin" },
    });
    assert.equal(res2.status, 200);
    assert.equal(res2.data.currentPage, 2);
    assert.equal(res2.data.hasMore, false);
    assert.deepEqual(page2.builder.skip.mock.calls[0].arguments, [2]);
  });

  test("returns an empty page when no users match", async (t) => {
    mockUserQueries(t, { users: [], totalCount: 0 });

    const res = await invokeAdminUsers(t, { query: { q: "nobody", role: "judge" } });

    assert.equal(res.status, 200);
    assert.deepEqual(res.data.users, []);
    assert.equal(res.data.totalCount, 0);
    assert.equal(res.data.totalPages, 0);
    assert.equal(res.data.hasMore, false);
  });

  test("rejects invalid pagination, role, and oversized search values", async (t) => {
    mockUserQueries(t, { users: [], totalCount: 0 });

    const badPage = await invokeAdminUsers(t, { query: { page: "0" } });
    assert.equal(badPage.status, 400);

    const badLimit = await invokeAdminUsers(t, {
      query: { limit: String(MAX_ADMIN_USERS_PAGE_SIZE + 1) },
    });
    assert.equal(badLimit.status, 400);

    const badRole = await invokeAdminUsers(t, { query: { role: "superadmin" } });
    assert.equal(badRole.status, 400);

    const longSearch = await invokeAdminUsers(t, { query: { q: "a".repeat(101) } });
    assert.equal(longSearch.status, 400);
  });

  test("rejects unauthenticated and non-admin callers", async (t) => {
    mockUserQueries(t, { users: [], totalCount: 0 });

    const missing = await invokeAdminUsers(t, { token: null });
    assert.equal(missing.status, 401);

    const participant = await invokeAdminUsers(t, {
      userOverrides: { role: "participant" },
    });
    assert.equal(participant.status, 403);
  });
});
