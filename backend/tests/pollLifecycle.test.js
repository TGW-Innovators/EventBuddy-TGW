process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Community = require("../models/Community");
const Registration = require("../models/Registration");
const Poll = require("../models/Poll");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result) {
  const query = {
    select: () => query,
    populate: () => query,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return query;
}

describe("Community poll early-close and safe removal (#393)", () => {
  const JWT_SECRET = "test-poll-lifecycle-secret-32-chars!";
  process.env.JWT_SECRET = JWT_SECRET;

  let server;
  let baseUrl;
  let pollsById = {};

  const users = {
    "u-org": { _id: "u-org", name: "Org", role: "organizer", email: "org@test.local", isVerified: true },
    "u-creator": { _id: "u-creator", name: "Creator", role: "participant", email: "c@test.local", isVerified: true },
    "u-other": { _id: "u-other", name: "Other", role: "participant", email: "o@test.local", isVerified: true },
  };
  const commId = "507f1f77bcf86cd799439001";
  const eventId = "507f1f77bcf86cd799439002";
  const community = {
    _id: commId,
    event: { _id: eventId, status: "published", organizer: "u-org", judges: [] },
    channels: [{ id: "general", name: "general", type: "text" }],
    members: [
      { user: "u-org", role: "organizer" },
      { user: "u-creator", role: "member" },
      { user: "u-other", role: "member" },
    ],
  };

  const originals = {
    userFindById: User.findById,
    communityFindById: Community.findById,
    registrationFindOne: Registration.findOne,
    pollFindById: Poll.findById,
    pollFindOneAndUpdate: Poll.findOneAndUpdate,
    pollDeleteOne: Poll.deleteOne,
  };

  const authHeaders = (userId) => ({
    Authorization: `Bearer ${jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: "1h" })}`,
  });

  const makePoll = (id, overrides = {}) => {
    const doc = {
      _id: id,
      community: commId,
      channel: "general",
      creator: "u-creator",
      question: "Lunch?",
      options: [{ id: "opt_1", text: "Pizza", votes: [] }, { id: "opt_2", text: "Pasta", votes: [] }],
      expiresAt: null,
      isClosed: false,
      closedAt: null,
      closedBy: null,
      archivedAt: null,
      populate: async function () {
        return this;
      },
      toObject() {
        const { populate, toObject, ...rest } = this;
        return rest;
      },
      ...overrides,
    };
    return doc;
  };

  before(async () => {
    User.findById = (id) => makeQuery(users[id?.toString()] || null);
    Community.findById = (id) => makeQuery(id?.toString() === commId ? community : null);
    Registration.findOne = () => makeQuery({ status: "registered" });
    Poll.findById = (id) => makeQuery(pollsById[id?.toString()] || null);
    Poll.findOneAndUpdate = async (filter, update) => {
      const doc = pollsById[String(filter._id)];
      if (!doc) return null;
      if (filter.isClosed === false && doc.isClosed) return null;
      if (filter.archivedAt === null && doc.archivedAt) return null;
      Object.assign(doc, update.$set);
      return doc;
    };
    Poll.deleteOne = async (filter) => {
      const doc = pollsById[String(filter._id)];
      if (!doc) return { deletedCount: 0 };
      const hasVotes = doc.options.some((o) => o.votes.length > 0);
      if (filter["options.votes.0"] && hasVotes) return { deletedCount: 0 };
      delete pollsById[String(filter._id)];
      return { deletedCount: 1 };
    };

    const app = express();
    app.use(express.json());
    app.use("/api/community", require("../routes/community"));
    app.use(errorHandler);
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = originals.userFindById;
    Community.findById = originals.communityFindById;
    Registration.findOne = originals.registrationFindOne;
    Poll.findById = originals.pollFindById;
    Poll.findOneAndUpdate = originals.pollFindOneAndUpdate;
    Poll.deleteOne = originals.pollDeleteOne;
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    pollsById = {};
  });

  test("rejects unauthorized member from closing or deleting another user's poll", async () => {
    pollsById["p1"] = makePoll("p1");
    assert.equal(
      (await fetch(`${baseUrl}/api/community/polls/p1/close`, { method: "POST", headers: authHeaders("u-other") })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/community/polls/p1`, { method: "DELETE", headers: authHeaders("u-other") })).status,
      403
    );
  });

  test("allows creator or organizer to close poll idempotently", async () => {
    pollsById["p1"] = makePoll("p1");
    const first = await (
      await fetch(`${baseUrl}/api/community/polls/p1/close`, { method: "POST", headers: authHeaders("u-creator") })
    ).json();
    assert.equal(first.success, true);
    assert.equal(first.alreadyClosed, false);
    assert.equal(first.poll.isClosed, true);

    const second = await (
      await fetch(`${baseUrl}/api/community/polls/p1/close`, { method: "POST", headers: authHeaders("u-org") })
    ).json();
    assert.equal(second.success, true);
    assert.equal(second.alreadyClosed, true);
    assert.equal(second.poll.isClosed, true);
  });

  test("deletes unvoted poll and archives poll with existing votes", async () => {
    pollsById["empty"] = makePoll("empty");
    const delRes = await (
      await fetch(`${baseUrl}/api/community/polls/empty`, { method: "DELETE", headers: authHeaders("u-creator") })
    ).json();
    assert.equal(delRes.action, "deleted");
    assert.equal(pollsById["empty"], undefined);

    pollsById["voted"] = makePoll("voted", {
      options: [{ id: "opt_1", text: "Pizza", votes: ["u-other"] }, { id: "opt_2", text: "Pasta", votes: [] }],
    });
    const archRes = await (
      await fetch(`${baseUrl}/api/community/polls/voted`, { method: "DELETE", headers: authHeaders("u-org") })
    ).json();
    assert.equal(archRes.action, "archived");
    assert.equal(archRes.poll.isClosed, true);
    assert.ok(pollsById["voted"].archivedAt);
  });
});

