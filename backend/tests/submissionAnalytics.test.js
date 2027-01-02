const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET =
  process.env.JWT_SECRET || "test-submission-analytics-secret";

const User = require("../models/User");
const Event = require("../models/Event");
const Submission = require("../models/Submission");
const submissionsRouter = require("../routes/submissions");
const { errorHandler } = require("../utils/errorHandler");
const {
  buildSubmissionAnalyticsPipeline,
  formatSubmissionAnalytics,
  computeSubmissionAnalyticsReference,
} = require("../utils/submissionAnalytics");

/**
 * Evaluates the exact MongoDB aggregation pipeline produced by
 * `buildSubmissionAnalyticsPipeline` against an in-memory submission array.
 */
function runAggregationPipelineInMemory(docs, pipeline) {
  const [matchStage, facetStage] = pipeline;
  const targetEvent = matchStage.$match.event;
  const matched = docs.filter((d) => String(d.event) === String(targetEvent));

  const isValidScore = (val) =>
    val !== null &&
    val !== undefined &&
    typeof val === "number" &&
    Number.isFinite(val) &&
    val >= 0 &&
    val <= 100;

  // Verify the pipeline declares the expected stages
  assert.ok(facetStage.$facet.totals);
  assert.ok(facetStage.$facet.dailyTrend);
  assert.ok(facetStage.$facet.statusBreakdown);
  assert.ok(facetStage.$facet.scoreBuckets);

  // 1. totals
  let total = 0;
  let screened = 0;
  let shortlisted = 0;
  let scoreSum = 0;
  for (const d of matched) {
    total += 1;
    if (isValidScore(d.aiScore)) {
      screened += 1;
      scoreSum += d.aiScore;
    }
    if (d.shortlistStatus === "shortlisted") {
      shortlisted += 1;
    }
  }
  const totals = total > 0 ? [{ _id: null, total, screened, shortlisted, scoreSum }] : [];

  // 2. dailyTrend
  const windowStart = facetStage.$facet.dailyTrend[0].$match.createdAt.$gte;
  const dailyCounts = new Map();
  for (const d of matched) {
    if (d.createdAt instanceof Date && !Number.isNaN(d.createdAt.getTime())) {
      if (d.createdAt >= windowStart) {
        const key = d.createdAt.toISOString().split("T")[0];
        dailyCounts.set(key, (dailyCounts.get(key) || 0) + 1);
      }
    }
  }
  const dailyTrend = Array.from(dailyCounts.entries()).map(([date, count]) => ({
    _id: date,
    count,
  }));

  // 3. statusBreakdown
  const statusCounts = new Map();
  for (const d of matched) {
    const key = d.status ?? "unknown";
    statusCounts.set(key, (statusCounts.get(key) || 0) + 1);
  }
  const statusBreakdown = Array.from(statusCounts.entries()).map(([status, count]) => ({
    _id: status,
    count,
  }));

  // 4. scoreBuckets
  const bucketCounts = new Map();
  for (const d of matched) {
    if (!isValidScore(d.aiScore)) continue;
    let bucket = "81-100";
    if (d.aiScore <= 20) bucket = "0-20";
    else if (d.aiScore <= 40) bucket = "21-40";
    else if (d.aiScore <= 60) bucket = "41-60";
    else if (d.aiScore <= 80) bucket = "61-80";
    bucketCounts.set(bucket, (bucketCounts.get(bucket) || 0) + 1);
  }
  const scoreBuckets = Array.from(bucketCounts.entries()).map(([bucket, count]) => ({
    _id: bucket,
    count,
  }));

  return [{ totals, dailyTrend, statusBreakdown, scoreBuckets }];
}

async function invokeAnalyticsRoute(t, { eventId = "event-1", userRole = "organizer", userId = "org-1" } = {}) {
  const user = {
    _id: userId,
    id: userId,
    email: "org@example.com",
    role: userRole,
    isVerified: true,
  };
  t.mock.method(User, "findById", () => ({
    select: async () => user,
  }));

  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);

  return new Promise((resolve) => {
    const req = {
      method: "GET",
      url: `/event/${eventId}/analytics`,
      originalUrl: `/api/submissions/event/${eventId}/analytics`,
      params: { eventId },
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

describe("Submission analytics MongoDB aggregation", () => {
  test("Submission schema indexes { event: 1, createdAt: 1 } for analytics", () => {
    const indexes = Submission.schema.indexes();
    const hasEventCreatedAtIndex = indexes.some(
      ([fields]) => fields.event === 1 && fields.createdAt === 1
    );
    assert.equal(hasEventCreatedAtIndex, true);
  });

  test("matches reference calculation on empty dataset", () => {
    const now = new Date("2027-01-01T12:00:00.000Z");
    const pipeline = buildSubmissionAnalyticsPipeline("event-1", now);
    const [facet] = runAggregationPipelineInMemory([], pipeline);
    const actual = formatSubmissionAnalytics(facet, now);
    const expected = computeSubmissionAnalyticsReference([], now);

    assert.deepEqual(actual, expected);
    assert.equal(actual.total, 0);
    assert.equal(actual.screened, 0);
    assert.equal(actual.shortlisted, 0);
    assert.equal(actual.avgScore, 0);
    assert.equal(actual.dailyTrend.length, 14);
    assert.deepEqual(actual.statusBreakdown, {});
    assert.deepEqual(actual.scoreBuckets, {
      "0-20": 0,
      "21-40": 0,
      "41-60": 0,
      "61-80": 0,
      "81-100": 0,
    });
  });

  test("handles null scores, missing timestamps, and out-of-range legacy values consistently", () => {
    const now = new Date("2027-01-15T12:00:00.000Z");
    const submissions = [
      { event: "event-1", status: "screened", shortlistStatus: "pending", aiScore: 0, createdAt: new Date("2027-01-15T08:00:00.000Z") },
      { event: "event-1", status: "screened", shortlistStatus: "shortlisted", aiScore: 20, createdAt: new Date("2027-01-14T08:00:00.000Z") },
      { event: "event-1", status: "shortlisted", shortlistStatus: "shortlisted", aiScore: 21, createdAt: new Date("2027-01-10T08:00:00.000Z") },
      { event: "event-1", status: "winner", shortlistStatus: "shortlisted", aiScore: 100, createdAt: new Date("2027-01-02T08:00:00.000Z") },
      // Null / missing / non-numeric / out-of-range legacy values
      { event: "event-1", status: "submitted", shortlistStatus: "pending", aiScore: null, createdAt: null },
      { event: "event-1", status: "screening_pending", shortlistStatus: "pending", aiScore: undefined, createdAt: undefined },
      { event: "event-1", status: "submitted", shortlistStatus: "pending", aiScore: -10, createdAt: new Date("2026-12-01T00:00:00.000Z") },
      { event: "event-1", status: "submitted", shortlistStatus: "pending", aiScore: 145, createdAt: new Date("2027-01-15T11:00:00.000Z") },
      { event: "event-1", status: "submitted", shortlistStatus: "pending", aiScore: NaN, createdAt: new Date("2027-01-15T11:00:00.000Z") },
      // Unrelated event must be excluded
      { event: "event-2", status: "winner", shortlistStatus: "shortlisted", aiScore: 99, createdAt: new Date("2027-01-15T11:00:00.000Z") },
    ];

    const pipeline = buildSubmissionAnalyticsPipeline("event-1", now);
    const [facet] = runAggregationPipelineInMemory(submissions, pipeline);
    const actual = formatSubmissionAnalytics(facet, now);
    const expected = computeSubmissionAnalyticsReference(
      submissions.filter((s) => s.event === "event-1"),
      now
    );

    assert.deepEqual(actual, expected);
    assert.equal(actual.total, 9);
    assert.equal(actual.screened, 4);
    assert.equal(actual.shortlisted, 3);
    assert.equal(actual.avgScore, Math.round((0 + 20 + 21 + 100) / 4));
    assert.equal(actual.scoreBuckets["0-20"], 2);
    assert.equal(actual.scoreBuckets["21-40"], 1);
    assert.equal(actual.scoreBuckets["81-100"], 1);
  });

  test("matches reference calculation across large 5,000-submission synthetic dataset", () => {
    const now = new Date("2027-01-20T12:00:00.000Z");
    const statuses = ["screening_pending", "screened", "shortlisted", "rejected", "winner", "submitted"];
    const docs = [];

    for (let i = 0; i < 5000; i++) {
      const event = i % 5 === 0 ? "event-other" : "event-large";
      const status = statuses[i % statuses.length];
      const shortlistStatus = status === "shortlisted" || status === "winner" ? "shortlisted" : "pending";
      const aiScore = i % 7 === 0 ? null : i % 101;
      const dayOffset = i % 20;
      const createdAt = i % 19 === 0 ? null : new Date(now.getTime() - dayOffset * 86400000);

      docs.push({ event, status, shortlistStatus, aiScore, createdAt });
    }

    const pipeline = buildSubmissionAnalyticsPipeline("event-large", now);
    const [facet] = runAggregationPipelineInMemory(docs, pipeline);
    const actual = formatSubmissionAnalytics(facet, now);
    const expected = computeSubmissionAnalyticsReference(
      docs.filter((d) => d.event === "event-large"),
      now
    );

    assert.deepEqual(actual, expected);
    assert.equal(actual.total, 4000);
  });

  test("GET /api/submissions/event/:eventId/analytics uses Submission.aggregate without Submission.find", async (t) => {
    const eventDoc = { _id: "event-1", organizer: "org-1" };
    t.mock.method(Event, "findById", async (id) => (id === "event-1" ? eventDoc : null));

    const findMock = t.mock.method(Submission, "find", () => {
      throw new Error("Submission.find must not be called for analytics");
    });

    const sampleDocs = [
      { event: "event-1", status: "screened", shortlistStatus: "shortlisted", aiScore: 85, createdAt: new Date() },
      { event: "event-1", status: "submitted", shortlistStatus: "pending", aiScore: null, createdAt: new Date() },
    ];
    const aggregateMock = t.mock.method(Submission, "aggregate", async (pipeline) =>
      runAggregationPipelineInMemory(sampleDocs, pipeline)
    );

    const res = await invokeAnalyticsRoute(t, { eventId: "event-1", userRole: "organizer", userId: "org-1" });
    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.analytics.total, 2);
    assert.equal(res.data.analytics.screened, 1);
    assert.equal(res.data.analytics.shortlisted, 1);
    assert.equal(res.data.analytics.avgScore, 85);
    assert.equal(res.data.analytics.scoreBuckets["81-100"], 1);
    assert.equal(aggregateMock.mock.callCount(), 1);
    assert.equal(findMock.mock.callCount(), 0);

    // Cross-organizer access is rejected with 403
    const forbidden = await invokeAnalyticsRoute(t, { eventId: "event-1", userRole: "organizer", userId: "org-other" });
    assert.equal(forbidden.status, 403);
  });
});
