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

describe("Community poll history pagination (#384)", () => {
  const JWT_SECRET = "test-poll-pagination-secret-32-chars!";
  process.env.JWT_SECRET = JWT_SECRET;

  let server;
  let baseUrl;
  let storedPolls = [];
  let lastSort = null;
  let lastLimit = null;

  const member = {
    _id: "u-member",
    name: "Member",
    role: "participant",
    email: "member@test.local",
    isVerified: true,
  };
  const commId = "507f1f77bcf86cd799439001";
  const eventId = "507f1f77bcf86cd799439002";
  const community = {
    _id: commId,
    event: { _id: eventId, status: "published", organizer: "u-org", judges: [] },
    channels: [{ id: "general", name: "general", type: "text" }],
    members: [{ user: member._id, role: "member" }],
  };

  const originals = {
    userFindById: User.findById,
    communityFindById: Community.findById,
    registrationFindOne: Registration.findOne,
    pollFind: Poll.find,
  };

  const authHeaders = () => ({
    Authorization: `Bearer ${jwt.sign({ id: member._id }, JWT_SECRET, { expiresIn: "1h" })}`,
  });

  const makePoll = (idHex, createdAt, expiresAt = null, isClosed = false) => ({
    _id: idHex,
    community: commId,
    channel: "general",
    creator: { _id: "u-org", name: "Host", role: "organizer" },
    question: `Poll ${idHex.slice(-4)}`,
    options: [{ id: "opt_1", text: "A", votes: [] }, { id: "opt_2", text: "B", votes: [] }],
    createdAt: new Date(createdAt),
    expiresAt: expiresAt ? new Date(expiresAt) : null,
    isClosed,
    toObject() {
      return { ...this };
    },
  });

  before(async () => {
    User.findById = (id) => makeQuery(id?.toString() === member._id ? member : null);
    Community.findById = (id) => makeQuery(id?.toString() === commId ? community : null);
    Registration.findOne = () => makeQuery({ status: "registered", participant: member._id });

    Poll.find = (filter) => {
      let rows = storedPolls.filter(
        (p) => String(p.community) === String(filter.community) && p.channel === filter.channel
      );
      if (filter.$or) {
        const ltDate = filter.$or[0].createdAt.$lt.getTime();
        const eqDate = filter.$or[1].createdAt.getTime();
        const ltId = String(filter.$or[1]._id.$lt);
        rows = rows.filter((p) => {
          const t = p.createdAt.getTime();
          return t < ltDate || (t === eqDate && String(p._id) < ltId);
        });
      }
      const query = {
        populate: () => query,
        sort: (spec) => {
          lastSort = spec;
          rows = [...rows].sort((a, b) => {
            const dt = b.createdAt.getTime() - a.createdAt.getTime();
            if (dt !== 0) return dt;
            return String(b._id).localeCompare(String(a._id));
          });
          return query;
        },
        limit: (n) => {
          lastLimit = n;
          rows = rows.slice(0, n);
          return query;
        },
        then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
        catch: (reject) => Promise.resolve(rows).catch(reject),
      };
      return query;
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
    Poll.find = originals.pollFind;
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    storedPolls = [];
    lastSort = null;
    lastLimit = null;
  });

  test("handles empty channel and single page with pagination metadata", async () => {
    const emptyRes = await fetch(`${baseUrl}/api/community/${commId}/channel/general/polls`, {
      headers: authHeaders(),
    });
    assert.equal(emptyRes.status, 200);
    const empty = await emptyRes.json();
    assert.deepEqual(empty.polls, []);
    assert.deepEqual(empty.pagination, { limit: 20, hasMore: false, nextCursor: null });

    storedPolls = [
      makePoll("507f1f77bcf86cd799439101", "2026-01-01T10:00:00.000Z"),
      makePoll("507f1f77bcf86cd799439102", "2026-01-02T10:00:00.000Z", "2020-01-01T00:00:00.000Z"),
    ];
    const singleRes = await fetch(`${baseUrl}/api/community/${commId}/channel/general/polls?limit=5`, {
      headers: authHeaders(),
    });
    assert.equal(singleRes.status, 200);
    const single = await singleRes.json();
    assert.deepEqual(single.polls.map((p) => p._id), [
      "507f1f77bcf86cd799439102",
      "507f1f77bcf86cd799439101",
    ]);
    assert.equal(single.polls[0].isExpired, true);
    assert.equal(single.polls[0].isClosed, true);
    assert.equal(single.polls[1].isExpired, false);
    assert.deepEqual(single.pagination, { limit: 5, hasMore: false, nextCursor: null });
    assert.deepEqual(lastSort, { createdAt: -1, _id: -1 });
  });

  test("paginates deterministically across duplicate timestamps without gaps or overlaps", async () => {
    const dupTime = "2026-01-05T12:00:00.000Z";
    storedPolls = [
      makePoll("507f1f77bcf86cd799439201", dupTime),
      makePoll("507f1f77bcf86cd799439202", dupTime),
      makePoll("507f1f77bcf86cd799439203", dupTime),
      makePoll("507f1f77bcf86cd799439204", "2026-01-06T12:00:00.000Z"),
    ];

    const p1 = await (
      await fetch(`${baseUrl}/api/community/${commId}/channel/general/polls?limit=2`, {
        headers: authHeaders(),
      })
    ).json();
    assert.deepEqual(p1.polls.map((p) => p._id), [
      "507f1f77bcf86cd799439204",
      "507f1f77bcf86cd799439203",
    ]);
    assert.equal(p1.pagination.hasMore, true);
    assert.ok(p1.pagination.nextCursor);

    const p2 = await (
      await fetch(
        `${baseUrl}/api/community/${commId}/channel/general/polls?limit=2&before=${encodeURIComponent(p1.pagination.nextCursor)}`,
        { headers: authHeaders() }
      )
    ).json();
    assert.deepEqual(p2.polls.map((p) => p._id), [
      "507f1f77bcf86cd799439202",
      "507f1f77bcf86cd799439201",
    ]);
    assert.equal(p2.pagination.hasMore, false);
    assert.equal(p2.pagination.nextCursor, null);
  });

  test("caps limit at 50 and rejects invalid limit or cursor with 400", async () => {
    const cappedRes = await fetch(`${baseUrl}/api/community/${commId}/channel/general/polls?limit=999`, {
      headers: authHeaders(),
    });
    assert.equal(cappedRes.status, 200);
    assert.equal((await cappedRes.json()).pagination.limit, 50);
    assert.equal(lastLimit, 51);

    for (const qs of ["limit=0", "limit=-1", "limit=abc", "before=not-a-cursor"]) {
      const res = await fetch(`${baseUrl}/api/community/${commId}/channel/general/polls?${qs}`, {
        headers: authHeaders(),
      });
      assert.equal(res.status, 400, qs);
    }
  });
});

