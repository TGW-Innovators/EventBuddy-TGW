process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
require("./fixtures/stubRoundNotificationRecipients").stubRoundNotificationRecipients();
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result) {
  const q = {
    select: () => q,
    populate: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return q;
}

describe("DELETE /api/rounds/:roundId reference guard (#299)", () => {
  let server;
  let baseUrl;
  let deletedIds;
  let submissionCounts;
  let countFilters;

  const users = {
    "u-org": { _id: "u-org", role: "organizer", email: "org@eb.test", isVerified: true },
    "u-other": { _id: "u-other", role: "organizer", email: "other@eb.test", isVerified: true },
  };

  const makeRound = (id, name) => ({
    _id: id,
    name,
    event: { _id: "evt-1", organizer: "u-org" },
    deleteOne: async () => {
      deletedIds.push(id);
    },
  });

  const rounds = {
    "r-empty": makeRound("r-empty", "Idea Screening"),
    "r-used": makeRound("r-used", "Finals"),
  };

  const orig = {
    userFindById: User.findById,
    roundFindById: Round.findById,
    submissionCountDocuments: Submission.countDocuments,
  };

  const signToken = (id) =>
    jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });

  before(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    User.findById = (id) => makeQuery(users[String(id)] || null);
    Round.findById = (id) => makeQuery(rounds[String(id)] || null);
    Submission.countDocuments = async (filter) => {
      countFilters.push(filter);
      return submissionCounts[String(filter?.round)] ?? 0;
    };

    const roundsRouter = require("../routes/rounds");
    const app = express();
    app.use(express.json());
    app.use("/api/rounds", roundsRouter);
    app.use(errorHandler);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    User.findById = orig.userFindById;
    Round.findById = orig.roundFindById;
    Submission.countDocuments = orig.submissionCountDocuments;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    deletedIds = [];
    countFilters = [];
    submissionCounts = { "r-empty": 0, "r-used": 2 };
  });

  test("deletes an empty round with no linked submissions", async () => {
    const res = await fetch(`${baseUrl}/api/rounds/r-empty`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-org")}` },
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.deepEqual(deletedIds, ["r-empty"]);
    assert.deepEqual(countFilters, [{ round: "r-empty" }]);
  });

  test("blocks deletion with 409 when submissions reference the round", async () => {
    const res = await fetch(`${baseUrl}/api/rounds/r-used`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-org")}` },
    });
    const body = await res.json();

    assert.equal(res.status, 409);
    assert.equal(body.success, false);
    assert.match(body.message, /Finals/);
    assert.match(body.message, /2 submission/);
    assert.deepEqual(deletedIds, []);
  });

  test("rejects unauthorized organizers before checking or deleting", async () => {
    const res = await fetch(`${baseUrl}/api/rounds/r-empty`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-other")}` },
    });

    assert.equal(res.status, 403);
    assert.deepEqual(countFilters, []);
    assert.deepEqual(deletedIds, []);
  });

  test("returns 404 when round does not exist", async () => {
    const res = await fetch(`${baseUrl}/api/rounds/r-missing`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-org")}` },
    });

    assert.equal(res.status, 404);
    assert.deepEqual(deletedIds, []);
  });
});
