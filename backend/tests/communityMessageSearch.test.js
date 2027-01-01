const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Event = require("../models/Event");
const Community = require("../models/Community");
const Message = require("../models/Message");
const Registration = require("../models/Registration");
const {
  MAX_SEARCH_QUERY_LENGTH,
  validateSearchQuery,
  buildChannelSearchFilter,
} = require("../utils/communitySearch");

describe("Community message search helper utilities", () => {
  test("validateSearchQuery trims valid input and rejects missing, blank, or oversized queries", () => {
    assert.deepEqual(validateSearchQuery("  hackathon rules  "), {
      valid: true,
      value: "hackathon rules",
    });
    assert.equal(validateSearchQuery(undefined).valid, false);
    assert.equal(validateSearchQuery("   ").valid, false);
    assert.equal(
      validateSearchQuery("a".repeat(MAX_SEARCH_QUERY_LENGTH + 1)).valid,
      false
    );
  });

  test("buildChannelSearchFilter scopes to community, channel, non-deleted, and optional cursor", () => {
    const cursorDate = new Date("2027-01-01T12:00:00.000Z");
    const filter = buildChannelSearchFilter({
      communityId: "comm-1",
      channelId: "general",
      query: "rubric",
      cursor: { createdAt: cursorDate, id: "507f1f77bcf86cd799439011" },
    });

    assert.equal(filter.community, "comm-1");
    assert.equal(filter.channel, "general");
    assert.equal(filter.deletedAt, null);
    assert.deepEqual(filter.$text, { $search: "rubric" });
    assert.ok(filter.$or);
  });
});

describe("GET /api/community/:communityId/channel/:channelId/messages/search", () => {
  const JWT_SECRET = "test-community-search-secret-32chars!";
  process.env.JWT_SECRET = JWT_SECRET;

  let app;
  let server;
  let baseUrl;
  let allMessages;

  const users = {
    "user-member": { _id: "user-member", role: "participant", name: "Alice", isVerified: true },
    "user-outsider": { _id: "user-outsider", role: "participant", name: "Bob", isVerified: true },
    "user-org": { _id: "user-org", role: "organizer", name: "Host", isVerified: true },
  };

  const eventDoc = {
    _id: "event-1",
    status: "published",
    organizer: "user-org",
    judges: [],
  };

  const communityDoc = {
    _id: "comm-1",
    event: eventDoc,
    channels: [{ id: "general" }, { id: "random" }],
    moderators: [],
    members: [],
    save: async () => communityDoc,
  };

  function makeToken(userId) {
    return jwt.sign({ id: userId }, JWT_SECRET);
  }

  function wrapQuery(docOrList) {
    let result = docOrList;
    const query = {
      populate() {
        return query;
      },
      select() {
        return query;
      },
      sort(sortSpec) {
        if (Array.isArray(result) && sortSpec?.createdAt === -1) {
          result = [...result].sort((a, b) => {
            const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
            return diff !== 0 ? diff : String(b._id).localeCompare(String(a._id));
          });
        }
        return query;
      },
      limit(n) {
        if (Array.isArray(result)) {
          result = result.slice(0, n);
        }
        return query;
      },
      then(resolve, reject) {
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return query;
  }

  before(async () => {
    User.findById = (id) => wrapQuery(users[id] || null);
    Community.findById = (id) => wrapQuery(id === "comm-1" ? communityDoc : null);
    Event.findById = (id) => wrapQuery(id === "event-1" ? eventDoc : null);
    Registration.findOne = (filter) => {
      const participantClause = filter.$or?.find((c) => c.participant);
      const pid = participantClause?.participant;
      return wrapQuery(pid === "user-member" ? { _id: "reg-1", status: "registered" } : null);
    };

    Message.find = (filter) => {
      const term = String(filter.$text?.$search || "").toLowerCase();
      const matched = allMessages.filter((msg) => {
        if (String(msg.community) !== String(filter.community)) return false;
        if (msg.channel !== filter.channel) return false;
        if (filter.deletedAt === null && msg.deletedAt != null) return false;
        if (term && !String(msg.content || "").toLowerCase().includes(term)) return false;
        if (filter.$or) {
          const ltDate = filter.$or[0].createdAt.$lt;
          const eqDate = filter.$or[1].createdAt;
          const ltId = String(filter.$or[1]._id.$lt);
          const msgTime = new Date(msg.createdAt).getTime();
          const inRange =
            msgTime < ltDate.getTime() ||
            (msgTime === eqDate.getTime() && String(msg._id) < ltId);
          if (!inRange) return false;
        }
        return true;
      });
      return wrapQuery(matched);
    };

    const communityRoutes = require("../routes/community");
    const { errorHandler } = require("../utils/errorHandler");
    app = express();
    app.use(express.json());
    app.use("/api/community", communityRoutes);
    app.use(errorHandler);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}/api/community`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    allMessages = [
      {
        _id: "507f1f77bcf86cd799439014",
        community: "comm-1",
        channel: "general",
        content: "Submission deadline extended to Friday",
        deletedAt: null,
        replyTo: { _id: "507f1f77bcf86cd799439001", content: "", deletedAt: new Date() },
        createdAt: new Date("2027-01-01T14:00:00.000Z"),
      },
      {
        _id: "507f1f77bcf86cd799439013",
        community: "comm-1",
        channel: "general",
        content: "Submission rubric updated",
        deletedAt: null,
        replyTo: null,
        createdAt: new Date("2027-01-01T13:00:00.000Z"),
      },
      {
        _id: "507f1f77bcf86cd799439012",
        community: "comm-1",
        channel: "general",
        content: "Submission deleted draft",
        deletedAt: new Date("2027-01-01T12:30:00.000Z"),
        replyTo: null,
        createdAt: new Date("2027-01-01T12:00:00.000Z"),
      },
      {
        _id: "507f1f77bcf86cd799439011",
        community: "comm-1",
        channel: "random",
        content: "Submission in random channel",
        deletedAt: null,
        replyTo: null,
        createdAt: new Date("2027-01-01T15:00:00.000Z"),
      },
    ];
  });

  test("rejects unauthenticated and unregistered callers", async () => {
    const unauth = await fetch(`${baseUrl}/comm-1/channel/general/messages/search?q=submission`);
    assert.equal(unauth.status, 401);

    const outsider = await fetch(`${baseUrl}/comm-1/channel/general/messages/search?q=submission`, {
      headers: { Authorization: `Bearer ${makeToken("user-outsider")}` },
    });
    assert.equal(outsider.status, 403);
  });

  test("rejects missing, blank, oversized query, invalid limit, or malformed cursor", async () => {
    const authHeaders = { Authorization: `Bearer ${makeToken("user-member")}` };

    const missingQ = await fetch(`${baseUrl}/comm-1/channel/general/messages/search`, {
      headers: authHeaders,
    });
    assert.equal(missingQ.status, 400);

    const oversizedQ = await fetch(
      `${baseUrl}/comm-1/channel/general/messages/search?q=${"a".repeat(MAX_SEARCH_QUERY_LENGTH + 1)}`,
      { headers: authHeaders }
    );
    assert.equal(oversizedQ.status, 400);

    const badLimit = await fetch(
      `${baseUrl}/comm-1/channel/general/messages/search?q=submission&limit=0`,
      { headers: authHeaders }
    );
    assert.equal(badLimit.status, 400);

    const badCursor = await fetch(
      `${baseUrl}/comm-1/channel/general/messages/search?q=submission&before=not-valid-cursor!`,
      { headers: authHeaders }
    );
    assert.equal(badCursor.status, 400);
  });

  test("excludes deleted messages, isolates channels, and paginates consistently", async () => {
    const authHeaders = { Authorization: `Bearer ${makeToken("user-member")}` };

    const page1Res = await fetch(
      `${baseUrl}/comm-1/channel/general/messages/search?q=submission&limit=1`,
      { headers: authHeaders }
    );
    assert.equal(page1Res.status, 200);
    const page1 = await page1Res.json();
    assert.equal(page1.messages.length, 1);
    assert.equal(page1.messages[0]._id, "507f1f77bcf86cd799439014");
    assert.ok(page1.messages[0].replyTo.deletedAt);
    assert.equal(page1.pagination.hasMore, true);
    assert.ok(page1.pagination.nextCursor);

    const page2Res = await fetch(
      `${baseUrl}/comm-1/channel/general/messages/search?q=submission&limit=1&before=${encodeURIComponent(
        page1.pagination.nextCursor
      )}`,
      { headers: authHeaders }
    );
    assert.equal(page2Res.status, 200);
    const page2 = await page2Res.json();
    assert.equal(page2.messages.length, 1);
    assert.equal(page2.messages[0]._id, "507f1f77bcf86cd799439013");
    assert.equal(page2.pagination.hasMore, false);
    assert.equal(page2.pagination.nextCursor, null);

    // Searching random channel returns only random channel's match
    const randomRes = await fetch(
      `${baseUrl}/comm-1/channel/random/messages/search?q=submission`,
      { headers: authHeaders }
    );
    assert.equal(randomRes.status, 200);
    const randomBody = await randomRes.json();
    assert.deepEqual(
      randomBody.messages.map((m) => m._id),
      ["507f1f77bcf86cd799439011"]
    );
  });
});
