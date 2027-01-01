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
  EDIT_WINDOW_MS,
  validateEditContent,
  evaluateEditPermission,
  evaluateDeletePermission,
} = require("../utils/communityMessages");

describe("Community message edit & delete policy helpers", () => {
  test("validateEditContent trims valid text and rejects empty or oversized text", () => {
    assert.deepEqual(validateEditContent("  hello world  "), {
      valid: true,
      value: "hello world",
    });
    assert.equal(validateEditContent("   ").valid, false);
    assert.equal(validateEditContent(null).valid, false);
    assert.equal(validateEditContent("a".repeat(2001)).valid, false);
  });

  test("evaluateEditPermission enforces owner, edit window, and non-deleted state", () => {
    const now = Date.now();
    const recentMsg = {
      sender: "user-1",
      createdAt: new Date(now - 60_000),
      deletedAt: null,
    };

    assert.equal(evaluateEditPermission(recentMsg, "user-1", now).allowed, true);
    assert.equal(evaluateEditPermission(recentMsg, "user-2", now).status, 403);
    assert.equal(
      evaluateEditPermission({ ...recentMsg, deletedAt: new Date() }, "user-1", now).status,
      409
    );

    if (EDIT_WINDOW_MS !== null) {
      const expiredMsg = {
        sender: "user-1",
        createdAt: new Date(now - EDIT_WINDOW_MS - 1000),
        deletedAt: null,
      };
      assert.equal(evaluateEditPermission(expiredMsg, "user-1", now).status, 403);
    }
  });

  test("evaluateDeletePermission permits owner and moderator roles only", () => {
    const msg = { sender: "user-1", deletedAt: null };
    assert.equal(evaluateDeletePermission(msg, "user-1", "member").allowed, true);
    assert.equal(evaluateDeletePermission(msg, "user-2", "moderator").allowed, true);
    assert.equal(evaluateDeletePermission(msg, "user-2", "organizer").allowed, true);
    assert.equal(evaluateDeletePermission(msg, "user-2", "admin").allowed, true);
    assert.equal(evaluateDeletePermission(msg, "user-2", "member").status, 403);
    assert.equal(
      evaluateDeletePermission({ ...msg, deletedAt: new Date() }, "user-1", "member").status,
      409
    );
  });
});

describe("Community message PATCH / DELETE HTTP routes", () => {
  const JWT_SECRET = "test-community-moderation-secret-32chars!";
  process.env.JWT_SECRET = JWT_SECRET;

  let app;
  let server;
  let baseUrl;
  let messagesStore;
  let simulateConcurrentDeleteOnUpdate = false;

  const users = {
    "user-owner": { _id: "user-owner", role: "participant", name: "Owner", isVerified: true },
    "user-other": { _id: "user-other", role: "participant", name: "Other", isVerified: true },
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

  function makeMessageDoc(overrides = {}) {
    return {
      _id: "msg-1",
      community: "comm-1",
      channel: "general",
      sender: "user-owner",
      content: "Original text",
      attachments: [{ url: "https://example.com/a.png" }],
      reactions: [{ emoji: "👍", users: ["user-other"] }],
      replyTo: null,
      createdAt: new Date(),
      editedAt: null,
      deletedAt: null,
      deletedBy: null,
      deletedByRole: null,
      ...overrides,
    };
  }

  function wrapQuery(doc) {
    const query = {
      populate() {
        return query;
      },
      select() {
        return query;
      },
      then(resolve, reject) {
        return Promise.resolve(doc).then(resolve, reject);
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
      return wrapQuery(
        pid === "user-owner" || pid === "user-other"
          ? { _id: "reg-1", status: "registered" }
          : null
      );
    };

    Message.findById = (id) => wrapQuery(messagesStore[id] || null);
    Message.findOne = (filter) => {
      const msg = messagesStore[filter._id];
      if (
        !msg ||
        String(msg.community) !== String(filter.community) ||
        String(msg.channel) !== String(filter.channel)
      ) {
        return wrapQuery(null);
      }
      return wrapQuery(msg);
    };
    Message.findOneAndUpdate = (filter, update) => {
      const msg = messagesStore[filter._id];
      if (
        !msg ||
        String(msg.community) !== String(filter.community) ||
        String(msg.channel) !== String(filter.channel) ||
        (filter.deletedAt === null && msg.deletedAt !== null) ||
        simulateConcurrentDeleteOnUpdate
      ) {
        if (simulateConcurrentDeleteOnUpdate && msg) {
          msg.deletedAt = new Date();
        }
        return wrapQuery(null);
      }
      Object.assign(msg, update.$set);
      return wrapQuery(msg);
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
    simulateConcurrentDeleteOnUpdate = false;
    messagesStore = {
      "msg-1": makeMessageDoc(),
      "msg-other-ch": makeMessageDoc({ _id: "msg-other-ch", channel: "random" }),
    };
  });

  test("owner can edit own message and non-owner/moderator cannot edit it", async () => {
    const nonOwnerRes = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-1`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${makeToken("user-other")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "Hacked" }),
    });
    assert.equal(nonOwnerRes.status, 403);

    const modRes = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-1`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${makeToken("user-org")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "Host rewrite" }),
    });
    assert.equal(modRes.status, 403);

    const ownerRes = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-1`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${makeToken("user-owner")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "  Updated text  " }),
    });
    assert.equal(ownerRes.status, 200);
    const body = await ownerRes.json();
    assert.equal(body.message.content, "Updated text");
    assert.ok(body.message.editedAt);
  });

  test("cross-channel message access returns 404", async () => {
    const res = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-other-ch`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${makeToken("user-owner")}` },
    });
    assert.equal(res.status, 404);
  });

  test("moderator/organizer can delete another user's message and deleted messages block edits/reactions", async () => {
    const nonModDel = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-1`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${makeToken("user-other")}` },
    });
    assert.equal(nonModDel.status, 403);

    const hostDel = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-1`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${makeToken("user-org")}` },
    });
    assert.equal(hostDel.status, 200);
    const delBody = await hostDel.json();
    assert.equal(delBody.message.content, "");
    assert.deepEqual(delBody.message.reactions, []);
    assert.ok(delBody.message.deletedAt);
    assert.equal(delBody.message.deletedByRole, "organizer");

    const editDeleted = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-1`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${makeToken("user-owner")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "Cannot edit" }),
    });
    assert.equal(editDeleted.status, 409);

    const reactDeleted = await fetch(`${baseUrl}/messages/msg-1/react`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${makeToken("user-other")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ emoji: "👍" }),
    });
    assert.equal(reactDeleted.status, 409);
  });

  test("concurrent edit racing with delete returns 409 without overwriting tombstone", async () => {
    simulateConcurrentDeleteOnUpdate = true;
    const res = await fetch(`${baseUrl}/comm-1/channel/general/messages/msg-1`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${makeToken("user-owner")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "Raced edit" }),
    });
    assert.equal(res.status, 409);
  });
});
