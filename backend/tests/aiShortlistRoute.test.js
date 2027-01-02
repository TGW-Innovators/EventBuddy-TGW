process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Submission = require("../models/Submission");
const openRouterClient = require("../utils/openRouterClient");
const { errorHandler } = require("../utils/errorHandler");
const router = require("../routes/submissions");

const shortlist = router.stack.find(
  ({ route }) => route?.path === "/event/:eventId/ai-shortlist" && route.methods.post
).route.stack.at(-1).handle;

const eventId = "000000000000000000000001";
const organizerId = "000000000000000000000002";
const eligibleId = "000000000000000000000003";
const unmatchedId = "000000000000000000000004";
const ineligibleId = "000000000000000000000005";

async function invokeShortlist(t, shortlistedIds) {
  const eligible = [screenedSubmission(eligibleId), screenedSubmission(unmatchedId)];
  const candidates = [...eligible, { _id: ineligibleId, screeningStatus: "failed" }];
  const writes = [];
  let matchedFilter;
  let batch = 0;

  t.mock.method(Event, "findById", async () => ({ _id: eventId, organizer: organizerId }));
  t.mock.method(Submission, "find", (filter) => {
    if (!filter._id) return Promise.resolve(candidates);
    matchedFilter = filter;
    return {
      populate: () => ({ populate: async () => candidates.filter((sub) => filter._id.$in.includes(sub._id)) }),
    };
  });
  t.mock.method(Submission, "updateMany", async (filter, update) => {
    writes.push({ filter, update });
  });
  t.mock.method(openRouterClient.chat.completions, "create", async () => ({
    // The selected fixture ID belongs to the first batch; later batches have no matches.
    choices: [{ message: { content: JSON.stringify({ shortlistedIds: batch++ === 0 ? shortlistedIds : [], rationale: "Selection rationale." }) } }],
  }));

  const req = {
    params: { eventId },
    user: { _id: organizerId, role: "organizer" },
    body: { prompt: "Pick the best projects", updateStatus: true },
  };
  const result = {};
  const res = {
    status(code) { result.status = code; return this; },
    json(data) { result.data = data; },
  };

  await shortlist(req, res, (error) => errorHandler(error, req, res, () => {}));
  return { ...result, writes, matchedFilter };
}

function screenedSubmission(_id) {
  return { _id, screeningStatus: "completed", aiProcessedAt: new Date(), aiScore: 85 };
}

describe("POST /api/submissions/event/:eventId/ai-shortlist (#374)", () => {
  test("returns a controlled 502 without changing statuses for null IDs", async (t) => {
    const result = await invokeShortlist(t, [eligibleId, null]);
    assert.equal(result.status, 502);
    assert.deepEqual(result.data, { success: false, message: "Invalid AI shortlist response. Please try again." });
    assert.deepEqual(result.writes, []);
    assert.equal(result.matchedFilter, undefined);
  });

  test("does not reject all submissions if the provider only returns unknown IDs", async (t) => {
    const result = await invokeShortlist(t, [ineligibleId]);
    assert.equal(result.status, 502);
    assert.deepEqual(result.writes, []);
  });

  test("updates and returns only the unique eligible matches from a valid mixed response", async (t) => {
    const result = await invokeShortlist(t, [eligibleId, ineligibleId, eligibleId]);
    assert.equal(result.status, 200);
    assert.equal(result.data.matchedCount, 1);
    assert.deepEqual(result.data.shortlisted.map((sub) => sub._id), [eligibleId]);
    assert.deepEqual(result.writes, [
      { filter: { event: eventId, _id: { $in: [eligibleId] } }, update: { $set: { shortlistStatus: "shortlisted", status: "shortlisted" } } },
      { filter: { event: eventId, _id: { $in: [unmatchedId] } }, update: { $set: { shortlistStatus: "rejected", status: "rejected" } } },
    ]);
  });

  test("preserves the existing behavior for an explicitly empty shortlist", async (t) => {
    const result = await invokeShortlist(t, []);
    assert.equal(result.status, 200);
    assert.equal(result.data.matchedCount, 0);
    assert.deepEqual(result.writes, [
      { filter: { event: eventId, _id: { $in: [eligibleId, unmatchedId] } }, update: { $set: { shortlistStatus: "rejected", status: "rejected" } } },
    ]);
  });
});
