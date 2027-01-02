const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET =
  process.env.JWT_SECRET || "test-submissions-pagination-secret";

const User = require("../models/User");
const Submission = require("../models/Submission");
const submissionsRouter = require("../routes/submissions");
const {
  DEFAULT_SUBMISSIONS_PAGE_SIZE,
  MAX_SUBMISSIONS_PAGE_SIZE,
} = submissionsRouter;
const { errorHandler } = require("../utils/errorHandler");

async function invokeMySubmissions(t, { query = {}, userOverrides = {} } = {}) {
  const user = {
    _id: "user-lead-1",
    id: "user-lead-1",
    email: "Participant@Example.com",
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
      url: "/my-submissions",
      originalUrl: "/api/submissions/my-submissions",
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
    submissionsRouter.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      }
    });
  });
}

function mockSubmissionQueries(
  t,
  { submissions = [], totalCount = submissions.length } = {}
) {
  const countDocuments = t.mock.method(
    Submission,
    "countDocuments",
    async () => totalCount
  );
  const builder = {
    populate: t.mock.fn(() => builder),
    sort: t.mock.fn(() => builder),
    skip: t.mock.fn(() => builder),
    limit: t.mock.fn(async () => submissions),
  };
  const find = t.mock.method(Submission, "find", () => builder);
  return { countDocuments, find, builder };
}

describe("Participant submission history pagination", () => {
  test("returns empty list and zero pagination metadata when participant has no submissions", async (t) => {
    mockSubmissionQueries(t, { submissions: [], totalCount: 0 });

    const res = await invokeMySubmissions(t);

    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.deepEqual(res.data.submissions, []);
    assert.equal(res.data.currentPage, 1);
    assert.equal(res.data.limit, DEFAULT_SUBMISSIONS_PAGE_SIZE);
    assert.equal(res.data.totalCount, 0);
    assert.equal(res.data.totalPages, 0);
    assert.equal(res.data.hasMore, false);
  });

  test("returns one-page result with bounded event/track populate and deterministic sort", async (t) => {
    const { builder, find, countDocuments } = mockSubmissionQueries(t, {
      submissions: [{ _id: "sub-1", projectTitle: "Demo" }],
      totalCount: 1,
    });

    const res = await invokeMySubmissions(t);

    assert.equal(res.status, 200);
    assert.equal(res.data.currentPage, 1);
    assert.equal(res.data.limit, DEFAULT_SUBMISSIONS_PAGE_SIZE);
    assert.equal(res.data.totalCount, 1);
    assert.equal(res.data.totalPages, 1);
    assert.equal(res.data.hasMore, false);

    assert.deepEqual(builder.populate.mock.calls[0].arguments, [
      { path: "event", select: "title category status eventStart eventEnd" },
    ]);
    assert.deepEqual(builder.populate.mock.calls[1].arguments, [
      "track",
      "name",
    ]);
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [
      { submittedAt: -1, _id: -1 },
    ]);
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [
      DEFAULT_SUBMISSIONS_PAGE_SIZE,
    ]);

    const filter = find.mock.calls[0].arguments[0];
    assert.deepEqual(countDocuments.mock.calls[0].arguments[0], filter);
  });

  test("handles multi-page submission history with hasMore continuation metadata", async (t) => {
    const page1Mock = mockSubmissionQueries(t, {
      submissions: [{ _id: "sub-5" }, { _id: "sub-4" }, { _id: "sub-3" }],
      totalCount: 5,
    });

    const res1 = await invokeMySubmissions(t, {
      query: { page: "1", limit: "3" },
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.data.currentPage, 1);
    assert.equal(res1.data.totalPages, 2);
    assert.equal(res1.data.totalCount, 5);
    assert.equal(res1.data.hasMore, true);
    assert.deepEqual(page1Mock.builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(page1Mock.builder.limit.mock.calls[0].arguments, [3]);

    t.mock.restoreAll();

    const page2Mock = mockSubmissionQueries(t, {
      submissions: [{ _id: "sub-2" }, { _id: "sub-1" }],
      totalCount: 5,
    });

    const res2 = await invokeMySubmissions(t, {
      query: { page: "2", limit: "3" },
    });
    assert.equal(res2.status, 200);
    assert.equal(res2.data.currentPage, 2);
    assert.equal(res2.data.totalPages, 2);
    assert.equal(res2.data.totalCount, 5);
    assert.equal(res2.data.hasMore, false);
    assert.deepEqual(page2Mock.builder.skip.mock.calls[0].arguments, [3]);
    assert.deepEqual(page2Mock.builder.limit.mock.calls[0].arguments, [3]);
  });

  test("uses single deduplicated $or filter for lead and team-member overlap", async (t) => {
    const records = [
      {
        _id: "sub-overlap",
        participant: "user-lead-1",
        teamMembers: [{ email: "participant@example.com" }],
      },
      {
        _id: "sub-team-only",
        participant: "user-other",
        teamMembers: [{ email: "participant@example.com" }],
      },
    ];
    const matches = (doc, filter) =>
      filter.$or.some(
        (clause) =>
          (clause.participant && doc.participant === clause.participant) ||
          (clause["teamMembers.email"] &&
            doc.teamMembers.some(
              (m) => m.email === clause["teamMembers.email"]
            ))
      );

    t.mock.method(
      Submission,
      "countDocuments",
      async (filter) => records.filter((d) => matches(d, filter)).length
    );
    const builder = {
      populate: () => builder,
      sort: () => builder,
      skip: () => builder,
      limit: async () => records,
    };
    const find = t.mock.method(Submission, "find", (filter) => {
      builder.limit = async () => records.filter((d) => matches(d, filter));
      return builder;
    });

    const res = await invokeMySubmissions(t);
    assert.equal(res.status, 200);
    assert.equal(res.data.totalCount, 2);
    assert.equal(res.data.submissions.length, 2);
    assert.deepEqual(find.mock.calls[0].arguments[0], {
      $or: [
        { participant: "user-lead-1" },
        { "teamMembers.email": "participant@example.com" },
      ],
    });
  });

  test("rejects invalid page and out-of-range limit query parameters", async (t) => {
    for (const query of [
      { page: "0" },
      { page: "-1" },
      { page: "abc" },
      { limit: "0" },
      { limit: String(MAX_SUBMISSIONS_PAGE_SIZE + 1) },
      { limit: "abc" },
    ]) {
      const res = await invokeMySubmissions(t, { query });
      assert.equal(res.status, 400);
      assert.equal(res.data.success, false);
      t.mock.restoreAll();
    }
  });
});
