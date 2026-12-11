const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Community = require("../models/Community");
const Event = require("../models/Event");
const Poll = require("../models/Poll");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");

describe("Community Poll Expiry State (GET & POST /vote)", () => {
  const JWT_SECRET = "test-poll-expiry-secret-32-chars!";
  process.env.JWT_SECRET = JWT_SECRET;

  let server;
  let baseUrl;
  let storedPolls;
  let updateManyCalls;

  const user = {
    _id: "user-participant",
    role: "participant",
    name: "Alice",
    email: "alice@example.com",
    isVerified: true,
  };

  function authHeader() {
    const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: "1h" });
    return { Authorization: `Bearer ${token}` };
  }

  function makePollDoc(data) {
    const doc = {
      ...data,
      options: data.options.map((o) => ({ ...o, votes: [...o.votes] })),
      async populate() {
        return doc;
      },
      async save() {
        const idx = storedPolls.findIndex((p) => p._id === doc._id);
        if (idx >= 0) storedPolls[idx] = doc;
        return doc;
      },
      toObject() {
        return {
          _id: doc._id,
          community: doc.community,
          channel: doc.channel,
          question: doc.question,
          options: doc.options,
          expiresAt: doc.expiresAt,
          isClosed: doc.isClosed,
        };
      },
    };
    return doc;
  }

  before(async () => {
    User.findById = () => ({ select: async () => user });
    Community.findById = (id) => ({
      populate: async () =>
        id === "comm-1"
          ? {
              _id: "comm-1",
              event: { _id: "evt-1", organizer: "org-1", visibility: "public", status: "published", judges: [] },
              channels: [{ id: "general", name: "General", type: "text" }],
              members: [user._id],
              async save() {},
            }
          : null,
    });
    Event.findById = () => ({
      select: async () => ({ _id: "evt-1", organizer: "org-1", status: "published" }),
    });
    Registration.findOne = async () => ({ _id: "reg-1", status: "confirmed" });
    Submission.findOne = async () => null;

    Poll.find = () => ({
      populate: () => ({
        sort: async () => storedPolls,
      }),
    });
    Poll.updateMany = async (filter, update) => {
      updateManyCalls.push({ filter, update });
      const ids = filter?._id?.$in || [];
      storedPolls.forEach((p) => {
        if (ids.includes(p._id)) p.isClosed = true;
      });
    };
    Poll.findById = async (id) => storedPolls.find((p) => p._id === id) || null;

    const communityRouter = require("../routes/community");
    const app = express();
    app.use(express.json());
    app.use("/api/community", communityRouter);
    app.use((err, req, res, next) => {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    updateManyCalls = [];
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    storedPolls = [
      makePollDoc({
        _id: "poll-expired",
        community: "comm-1",
        channel: "general",
        question: "Expired poll?",
        options: [
          { id: "opt-1", text: "Yes", votes: ["user-other"] },
          { id: "opt-2", text: "No", votes: [] },
        ],
        expiresAt: past,
        isClosed: false,
      }),
      makePollDoc({
        _id: "poll-future",
        community: "comm-1",
        channel: "general",
        question: "Future poll?",
        options: [
          { id: "opt-1", text: "Yes", votes: [] },
          { id: "opt-2", text: "No", votes: [] },
        ],
        expiresAt: future,
        isClosed: false,
      }),
      makePollDoc({
        _id: "poll-manual-closed",
        community: "comm-1",
        channel: "general",
        question: "Manually closed?",
        options: [
          { id: "opt-1", text: "Yes", votes: [] },
          { id: "opt-2", text: "No", votes: [] },
        ],
        expiresAt: null,
        isClosed: true,
      }),
      makePollDoc({
        _id: "poll-no-expiry",
        community: "comm-1",
        channel: "general",
        question: "Open forever?",
        options: [
          { id: "opt-1", text: "Yes", votes: [] },
          { id: "opt-2", text: "No", votes: [] },
        ],
        expiresAt: null,
        isClosed: false,
      }),
    ];
  });

  test("GET /polls reconciles expired polls as closed while preserving results and open states", async () => {
    const res = await fetch(`${baseUrl}/api/community/comm-1/channel/general/polls`, {
      headers: authHeader(),
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    const byId = Object.fromEntries(body.polls.map((p) => [p._id, p]));

    assert.strictEqual(byId["poll-expired"].isClosed, true);
    assert.strictEqual(byId["poll-expired"].isExpired, true);
    assert.strictEqual(byId["poll-expired"].options[0].votes.length, 1);

    assert.strictEqual(byId["poll-future"].isClosed, false);
    assert.strictEqual(byId["poll-future"].isExpired, false);

    assert.strictEqual(byId["poll-manual-closed"].isClosed, true);
    assert.strictEqual(byId["poll-manual-closed"].isExpired, false);

    assert.strictEqual(byId["poll-no-expiry"].isClosed, false);
    assert.strictEqual(byId["poll-no-expiry"].isExpired, false);

    assert.strictEqual(updateManyCalls.length, 1);
    assert.deepStrictEqual(updateManyCalls[0].filter._id.$in, ["poll-expired"]);
  });

  test("POST /polls/:pollId/vote rejects expired & manually closed polls and allows future & non-expiring polls", async () => {
    const expiredVote = await fetch(`${baseUrl}/api/community/polls/poll-expired/vote`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ optionId: "opt-1" }),
    });
    assert.strictEqual(expiredVote.status, 400);

    const closedVote = await fetch(`${baseUrl}/api/community/polls/poll-manual-closed/vote`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ optionId: "opt-1" }),
    });
    assert.strictEqual(closedVote.status, 400);

    const futureVote = await fetch(`${baseUrl}/api/community/polls/poll-future/vote`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ optionId: "opt-1" }),
    });
    assert.strictEqual(futureVote.status, 200);
    const futureBody = await futureVote.json();
    assert.strictEqual(futureBody.poll.isClosed, false);
    assert.strictEqual(futureBody.poll.isExpired, false);

    const noExpiryVote = await fetch(`${baseUrl}/api/community/polls/poll-no-expiry/vote`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ optionId: "opt-2" }),
    });
    assert.strictEqual(noExpiryVote.status, 200);
    const noExpiryBody = await noExpiryVote.json();
    assert.strictEqual(noExpiryBody.poll.isClosed, false);
  });

  test("treats exact expiry timestamp (now === expiresAt) as expired on GET and POST /vote", async () => {
    const exactNow = new Date("2026-12-07T12:00:00.000Z");
    const RealDate = Date;
    global.Date = class extends RealDate {
      constructor(...args) {
        return args.length === 0 ? new RealDate(exactNow.getTime()) : new RealDate(...args);
      }
      static now() {
        return exactNow.getTime();
      }
    };
    try {
      storedPolls = [
        makePollDoc({
          _id: "poll-exact-boundary",
          community: "comm-1",
          channel: "general",
          question: "Exact boundary?",
          options: [
            { id: "opt-1", text: "Yes", votes: [] },
            { id: "opt-2", text: "No", votes: [] },
          ],
          expiresAt: "2026-12-07T12:00:00.000Z",
          isClosed: false,
        }),
      ];

      const getRes = await fetch(`${baseUrl}/api/community/comm-1/channel/general/polls`, {
        headers: authHeader(),
      });
      assert.strictEqual(getRes.status, 200);
      const getBody = await getRes.json();
      assert.strictEqual(getBody.polls[0].isExpired, true);
      assert.strictEqual(getBody.polls[0].isClosed, true);

      const voteRes = await fetch(`${baseUrl}/api/community/polls/poll-exact-boundary/vote`, {
        method: "POST",
        headers: { ...authHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({ optionId: "opt-1" }),
      });
      assert.strictEqual(voteRes.status, 400);
    } finally {
      global.Date = RealDate;
    }
  });
});
