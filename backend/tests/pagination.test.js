const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const Event = require("../models/Event");
const Submission = require("../models/Submission");
const Registration = require("../models/Registration");
const submissionsRouter = require("../routes/submissions");
const registrationsRouter = require("../routes/registrations");
const {
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  MAX_PAGINATION_OFFSET,
  parsePaginationParam,
  parsePaginationQuery,
} = require("../utils/pagination");

const listSubmissionsHandler = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.get
).route.stack.at(-1).handle;

const listRegistrationsHandler = registrationsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.get
).route.stack.at(-1).handle;

function invokeHandler(handler, query = {}) {
  const req = {
    params: { eventId: "event-1" },
    query,
    user: { _id: "org-1", role: "organizer" },
  };
  return new Promise((resolve) => {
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
    handler(req, res, (err) => {
      resolve({ status: err?.statusCode || 500, error: err });
    });
  });
}

function mockListQueries(t, Model, docs = []) {
  t.mock.method(Event, "findById", async () => ({ _id: "event-1", organizer: "org-1" }));
  t.mock.method(Model, "countDocuments", async () => docs.length);
  const builder = {
    populate: t.mock.fn(() => builder),
    sort: t.mock.fn(() => builder),
    skip: t.mock.fn(() => builder),
    limit: t.mock.fn(async () => docs),
  };
  t.mock.method(Model, "find", () => builder);
  return builder;
}

describe("Shared strict pagination parser (#308)", () => {
  test("uses default when missing or empty", () => {
    assert.deepEqual(parsePaginationParam(undefined, "Page", { defaultValue: 1 }), { value: 1 });
    assert.deepEqual(parsePaginationParam("", "Limit", { defaultValue: 20, max: 100 }), { value: 20 });
  });

  test("accepts positive safe integers within bounds", () => {
    assert.deepEqual(parsePaginationParam("3", "Page", { defaultValue: 1 }), { value: 3 });
    assert.deepEqual(parsePaginationParam(" 100 ", "Limit", { defaultValue: 20, max: MAX_LIST_PAGE_SIZE }), { value: 100 });
  });

  test("rejects zero, negative, decimal, partial numeric, non-string, and oversized values", () => {
    for (const bad of ["0", "-1", "1.5", "20abc", "abc", ["2"], "9007199254740993"]) {
      assert.match(parsePaginationParam(bad, "Limit", { defaultValue: 20, max: 100 }).error, /positive integer/);
    }
    assert.match(parsePaginationParam("101", "Limit", { defaultValue: 20, max: 100 }).error, /must not exceed 100/);
  });

  test("bounds computed database offset to MAX_PAGINATION_OFFSET", () => {
    assert.deepEqual(parsePaginationQuery({ page: "501", limit: "20" }), {
      page: 501,
      limit: 20,
      skip: MAX_PAGINATION_OFFSET,
    });
    assert.match(
      parsePaginationQuery({ page: "502", limit: "20" }).error,
      /offset must not exceed 10000/
    );
    assert.match(
      parsePaginationQuery({ page: "1000000", limit: "100" }).error,
      /offset must not exceed 10000/
    );
    assert.match(
      parsePaginationQuery({ page: "9007199254740991", limit: "20" }).error,
      /offset must not exceed 10000/
    );
  });
});

for (const [label, handler, Model] of [
  ["GET /api/submissions/event/:eventId", listSubmissionsHandler, Submission],
  ["GET /api/registrations/event/:eventId", listRegistrationsHandler, Registration],
]) {
  describe(`${label} strict pagination (#308)`, () => {
    test("uses page 1 and default limit when omitted", async (t) => {
      const builder = mockListQueries(t, Model, [{ _id: "doc-1" }]);
      const res = await invokeHandler(handler, {});
      assert.equal(res.status, 200);
      assert.deepEqual(builder.skip.mock.calls[0].arguments, [0]);
      assert.deepEqual(builder.limit.mock.calls[0].arguments, [DEFAULT_LIST_PAGE_SIZE]);
      assert.equal(res.data.currentPage, 1);
    });

    test("applies valid page and limit values", async (t) => {
      const builder = mockListQueries(t, Model, [{ _id: "doc-1" }]);
      const res = await invokeHandler(handler, { page: "2", limit: "25" });
      assert.equal(res.status, 200);
      assert.deepEqual(builder.skip.mock.calls[0].arguments, [25]);
      assert.deepEqual(builder.limit.mock.calls[0].arguments, [25]);
      assert.equal(res.data.currentPage, 2);
    });

    test("rejects zero, negative, decimal, partial, and excessive pagination params with 400", async (t) => {
      const findSpy = t.mock.method(Model, "find", () => {
        throw new Error("DB query must not run for invalid pagination");
      });
      t.mock.method(Event, "findById", async () => ({ _id: "event-1", organizer: "org-1" }));

      for (const query of [
        { page: "0" },
        { page: "-1" },
        { page: "1.5" },
        { page: "2abc" },
        { limit: "0" },
        { limit: "-5" },
        { limit: "20abc" },
        { limit: "1000000" },
        { limit: "101" },
        { page: "502", limit: "20" },
        { page: "1000000", limit: "100" },
        { page: "9007199254740991", limit: "20" },
      ]) {
        const res = await invokeHandler(handler, query);
        assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(query)}`);
      }
      assert.equal(findSpy.mock.callCount(), 0);
    });
  });
}
