const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");
const { io: Client } = require("socket.io-client");

const User = require("../models/User");
const Event = require("../models/Event");
const Community = require("../models/Community");
const Message = require("../models/Message");
const Poll = require("../models/Poll");
const Registration = require("../models/Registration");
const { initSocket } = require("../socket");
const {
  isDefaultChannel,
  slugifyChannelId,
  validateCreateChannelPayload,
  validateUpdateChannelPayload,
} = require("../utils/communityChannels");

describe("Community Channel Management (#394)", () => {
  const JWT_SECRET = "test-channel-mgmt-secret-32-chars!";
  process.env.JWT_SECRET = JWT_SECRET;

  const mockUsers = {
    "507f1f77bcf86cd799439001": {
      _id: "507f1f77bcf86cd799439001",
      role: "admin",
      name: "Admin User",
      email: "admin@test.local",
      isVerified: true,
    },
    "507f1f77bcf86cd799439002": {
      _id: "507f1f77bcf86cd799439002",
      role: "organizer",
      name: "Organizer User",
      email: "organizer@test.local",
      isVerified: true,
    },
    "507f1f77bcf86cd799439003": {
      _id: "507f1f77bcf86cd799439003",
      role: "participant",
      name: "Judge Moderator",
      email: "judge@test.local",
      isVerified: true,
    },
    "507f1f77bcf86cd799439004": {
      _id: "507f1f77bcf86cd799439004",
      role: "participant",
      name: "Registered Member",
      email: "member@test.local",
      isVerified: true,
    },
    "507f1f77bcf86cd799439005": {
      _id: "507f1f77bcf86cd799439005",
      role: "organizer",
      name: "Other Organizer",
      email: "other-org@test.local",
      isVerified: true,
    },
  };

  const mockEvent = {
    _id: "507f1f77bcf86cd799439011",
    title: "Channel Sync Summit",
    organizer: "507f1f77bcf86cd799439002",
    visibility: "public",
    status: "published",
    judges: [{ user: "507f1f77bcf86cd799439003", email: "judge@test.local" }],
  };

  let mockCommunity;
  let mockMessages;
  let mockPolls;

  let app;
  let server;
  let ioServer;
  let baseUrl;

  const originals = {
    UserFindById: User.findById,
    EventFindById: Event.findById,
    CommunityFindById: Community.findById,
    CommunityFindOne: Community.findOne,
    RegistrationFindOne: Registration.findOne,
    MessageFind: Message.find,
    MessageCreate: Message.create,
    MessageFindById: Message.findById,
    PollFind: Poll.find,
    PollCreate: Poll.create,
    PollFindById: Poll.findById,
    PollCastVote: Poll.castVote,
  };

  const makeToken = (userId) =>
    jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: "1h" });

  function resetMockState() {
    // Include a legacy default channel without isDefault: true to test migration/regression
    mockCommunity = {
      _id: "507f1f77bcf86cd799439021",
      event: mockEvent,
      name: "Channel Sync Summit Community",
      channels: [
        { id: "general", name: "general", type: "text", description: "General" },
        {
          id: "announcements",
          name: "announcements",
          type: "announcement",
          description: "Broadcasts",
          isDefault: true,
        },
        {
          id: "mentoring",
          name: "Mentoring",
          type: "text",
          description: "Mentor Q&A",
          isDefault: false,
          isArchived: false,
        },
      ],
      members: [
        { user: "507f1f77bcf86cd799439002", role: "admin" },
        { user: "507f1f77bcf86cd799439004", role: "member" },
      ],
      save: async function () {
        return this;
      },
      populate: async function () {
        return this;
      },
    };

    mockMessages = [
      {
        _id: "507f1f77bcf86cd799439031",
        community: mockCommunity._id,
        channel: "mentoring",
        sender: { _id: "507f1f77bcf86cd799439004", name: "Registered Member" },
        content: "Historical mentoring question",
        reactions: [],
        createdAt: new Date("2027-01-01T10:00:00Z"),
        save: async function () {
          return this;
        },
        populate: async function () {
          return this;
        },
      },
    ];

    mockPolls = [
      {
        _id: "507f1f77bcf86cd799439041",
        community: mockCommunity._id,
        channel: "mentoring",
        creator: { _id: "507f1f77bcf86cd799439002", name: "Organizer User" },
        question: "Preferred mentoring slot?",
        options: [
          { id: "opt_1", text: "Morning", votes: [] },
          { id: "opt_2", text: "Afternoon", votes: [] },
        ],
        isClosed: false,
        expiresAt: null,
        createdAt: new Date("2027-01-01T10:05:00Z"),
        populate: async function () {
          return this;
        },
      },
    ];
  }

  before(async () => {
    resetMockState();

    User.findById = (id) => ({
      select: async () => mockUsers[id?.toString()] || null,
    });
    Event.findById = (id) => ({
      select: async () =>
        id?.toString() === mockEvent._id ? mockEvent : null,
    });
    Community.findById = (id) => ({
      populate: async () =>
        id?.toString() === mockCommunity._id ? mockCommunity : null,
    });
    Community.findOne = async (query) => {
      if (query?.event?.toString() === mockEvent._id) return mockCommunity;
      return null;
    };
    Registration.findOne = async (query) => {
      const uid =
        query?.$or?.[0]?.participant?.toString() ||
        query?.$or?.[1]?.["teamMembers.user"]?.toString();
      if (uid === "507f1f77bcf86cd799439004") {
        return { _id: "reg-1", event: mockEvent._id, status: "registered" };
      }
      return null;
    };
    Message.find = (filter) => {
      const filtered = mockMessages.filter(
        (m) =>
          String(m.community) === String(filter.community) &&
          m.channel === filter.channel
      );
      const chain = {
        populate: () => chain,
        sort: () => chain,
        limit: async (n) => filtered.slice(0, n),
      };
      return chain;
    };
    Message.create = async (doc) => {
      const created = {
        ...doc,
        _id: `507f1f77bcf86cd7994390${32 + mockMessages.length}`,
        reactions: [],
        createdAt: new Date(),
        populate: async function () {
          this.sender = mockUsers[doc.sender?.toString()] || {
            _id: doc.sender,
            name: "User",
          };
          return this;
        },
      };
      mockMessages.push(created);
      return created;
    };
    Message.findById = async (id) =>
      mockMessages.find((m) => String(m._id) === String(id)) || null;

    Poll.find = (filter) => {
      const filtered = mockPolls.filter(
        (p) =>
          String(p.community) === String(filter.community) &&
          p.channel === filter.channel
      );
      const chain = {
        populate: () => chain,
        sort: async () => filtered,
      };
      return chain;
    };
    Poll.create = async (doc) => {
      const created = {
        ...doc,
        _id: `507f1f77bcf86cd7994390${42 + mockPolls.length}`,
        isClosed: false,
        createdAt: new Date(),
        populate: async function () {
          return this;
        },
      };
      mockPolls.push(created);
      return created;
    };
    Poll.findById = async (id) =>
      mockPolls.find((p) => String(p._id) === String(id)) || null;
    Poll.castVote = async (poll) => poll;

    app = express();
    app.use(express.json());
    app.use("/api/community", require("../routes/community"));
    app.use((err, req, res, next) => {
      res
        .status(err.statusCode || 500)
        .json({ success: false, message: err.message });
    });

    server = http.createServer(app);
    ioServer = initSocket(server);

    await new Promise((resolve) => {
      server.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = originals.UserFindById;
    Event.findById = originals.EventFindById;
    Community.findById = originals.CommunityFindById;
    Community.findOne = originals.CommunityFindOne;
    Registration.findOne = originals.RegistrationFindOne;
    Message.find = originals.MessageFind;
    Message.create = originals.MessageCreate;
    Message.findById = originals.MessageFindById;
    Poll.find = originals.PollFind;
    Poll.create = originals.PollCreate;
    Poll.findById = originals.PollFindById;
    Poll.castVote = originals.PollCastVote;

    if (ioServer) {
      ioServer.disconnectSockets(true);
      await new Promise((resolve) => ioServer.close(resolve));
      if (Array.isArray(ioServer.redisClients)) {
        await Promise.allSettled(
          ioServer.redisClients.map((c) =>
            c.isOpen ? c.quit() : Promise.resolve()
          )
        );
      }
    }
    if (server) {
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  });

  beforeEach(() => {
    resetMockState();
  });

  test("Model & validation helpers enforce schema fields, slugification, bounds, and default protection", () => {
    const channelSchema = Community.schema.path("channels").schema;
    assert.ok(channelSchema.path("isDefault"));
    assert.ok(channelSchema.path("isArchived"));
    assert.ok(channelSchema.path("archivedAt"));
    assert.ok(channelSchema.path("archivedBy"));

    // Legacy default channel without isDefault: true is still protected
    assert.strictEqual(isDefaultChannel({ id: "general" }), true);
    assert.strictEqual(
      isDefaultChannel({ id: "custom-room", isDefault: false }),
      false
    );

    assert.strictEqual(
      slugifyChannelId("  AI & Robotics Track!  "),
      "ai-robotics-track"
    );

    const dup = validateCreateChannelPayload(
      { name: "Mentoring", id: "MENTORING", type: "text" },
      mockCommunity.channels
    );
    assert.strictEqual(dup.status, 409);

    const tooLong = validateCreateChannelPayload(
      { name: "a".repeat(51), type: "text" },
      mockCommunity.channels
    );
    assert.ok(tooLong.error.includes("50"));

    const invalidType = validateCreateChannelPayload(
      { name: "Tracks", type: "voice" },
      mockCommunity.channels
    );
    assert.ok(invalidType.error);

    const immutableId = validateUpdateChannelPayload({ id: "new-id" });
    assert.ok(immutableId.error);
  });

  test("POST /channels enforces organizer/moderator permissions and creates unique channels", async () => {
    // Unauthenticated
    const unauth = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Design Track" }),
      }
    );
    assert.strictEqual(unauth.status, 401);

    // Participant blocked
    const memberRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${makeToken("507f1f77bcf86cd799439004")}`,
        },
        body: JSON.stringify({ name: "Design Track" }),
      }
    );
    assert.strictEqual(memberRes.status, 403);

    // Other organizer blocked
    const otherOrgRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${makeToken("507f1f77bcf86cd799439005")}`,
        },
        body: JSON.stringify({ name: "Design Track" }),
      }
    );
    assert.strictEqual(otherOrgRes.status, 403);

    // Judge (moderator) permitted
    const modRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${makeToken("507f1f77bcf86cd799439003")}`,
        },
        body: JSON.stringify({
          name: "AI Track",
          type: "announcement",
          description: "Official AI track updates",
        }),
      }
    );
    assert.strictEqual(modRes.status, 201);
    const modData = await modRes.json();
    assert.strictEqual(modData.channel.id, "ai-track");
    assert.strictEqual(modData.channel.type, "announcement");
    assert.strictEqual(modData.channel.isDefault, false);

    // Duplicate ID rejected
    const dupRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${makeToken("507f1f77bcf86cd799439002")}`,
        },
        body: JSON.stringify({ name: "AI Track 2", id: "ai-track" }),
      }
    );
    assert.strictEqual(dupRes.status, 409);
  });

  test("PATCH /channels/:channelId protects defaults and enforces announcement role permissions", async () => {
    const orgToken = makeToken("507f1f77bcf86cd799439002");
    const memberToken = makeToken("507f1f77bcf86cd799439004");

    // Legacy default channel protected
    const defRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels/general`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({ name: "Renamed General" }),
      }
    );
    assert.strictEqual(defRes.status, 400);

    // Non-default channel updated to announcement type
    const updateRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels/mentoring`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({
          name: "Mentor Broadcasts",
          type: "announcement",
          description: "Updates from mentors",
        }),
      }
    );
    assert.strictEqual(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.strictEqual(updated.channel.name, "Mentor Broadcasts");
    assert.strictEqual(updated.channel.type, "announcement");

    // Participant cannot post in newly switched announcement channel
    const postBlocked = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channel/mentoring/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberToken}`,
        },
        body: JSON.stringify({ content: "Can I post here?" }),
      }
    );
    assert.strictEqual(postBlocked.status, 403);

    // Organizer can post in announcement channel
    const postAllowed = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channel/mentoring/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({ content: "Mentor office hours start at 4 PM" }),
      }
    );
    assert.strictEqual(postAllowed.status, 201);
  });

  test("Archiving protects defaults, keeps historical messages/polls readable, and blocks writes", async () => {
    const orgToken = makeToken("507f1f77bcf86cd799439002");
    const memberToken = makeToken("507f1f77bcf86cd799439004");

    // Cannot archive default channel
    const defArchive = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels/announcements/archive`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({ isArchived: true }),
      }
    );
    assert.strictEqual(defArchive.status, 400);

    // Archive non-default channel
    const archRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels/mentoring/archive`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({ isArchived: true }),
      }
    );
    assert.strictEqual(archRes.status, 200);
    const archData = await archRes.json();
    assert.strictEqual(archData.channel.isArchived, true);
    assert.ok(archData.channel.archivedAt);

    // Historical messages and polls remain readable
    const histMsgs = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channel/mentoring/messages`,
      { headers: { Authorization: `Bearer ${memberToken}` } }
    );
    assert.strictEqual(histMsgs.status, 200);
    const histMsgsBody = await histMsgs.json();
    assert.strictEqual(histMsgsBody.messages.length, 1);

    const histPolls = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channel/mentoring/polls`,
      { headers: { Authorization: `Bearer ${memberToken}` } }
    );
    assert.strictEqual(histPolls.status, 200);
    const histPollsBody = await histPolls.json();
    assert.strictEqual(histPollsBody.polls.length, 1);

    // Writing messages, polls, reactions, and votes to archived channel is blocked
    const msgWrite = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channel/mentoring/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({ content: "Late message" }),
      }
    );
    assert.strictEqual(msgWrite.status, 403);

    const pollWrite = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channel/mentoring/polls`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({ question: "Late poll?", options: ["A", "B"] }),
      }
    );
    assert.strictEqual(pollWrite.status, 403);

    const reactWrite = await fetch(
      `${baseUrl}/api/community/messages/${mockMessages[0]._id}/react`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberToken}`,
        },
        body: JSON.stringify({ emoji: "👍" }),
      }
    );
    assert.strictEqual(reactWrite.status, 403);

    const voteWrite = await fetch(
      `${baseUrl}/api/community/polls/${mockPolls[0]._id}/vote`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberToken}`,
        },
        body: JSON.stringify({ optionId: "opt_1" }),
      }
    );
    assert.strictEqual(voteWrite.status, 403);

    // Unarchive restores write capability
    const unarchRes = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channels/mentoring/archive`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgToken}`,
        },
        body: JSON.stringify({ isArchived: false }),
      }
    );
    assert.strictEqual(unarchRes.status, 200);

    const postAfterRestore = await fetch(
      `${baseUrl}/api/community/${mockCommunity._id}/channel/mentoring/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberToken}`,
        },
        body: JSON.stringify({ content: "Channel is active again!" }),
      }
    );
    assert.strictEqual(postAfterRestore.status, 201);
  });

  test("Socket.IO emits channels_updated and revokes typing authorization when channel is archived", async () => {
    const memberToken = makeToken("507f1f77bcf86cd799439004");
    const orgToken = makeToken("507f1f77bcf86cd799439002");

    const client = Client(baseUrl, {
      auth: { token: memberToken },
      transports: ["websocket"],
      reconnection: false,
    });

    try {
      await new Promise((resolve, reject) => {
        client.on("connect", resolve);
        client.on("connect_error", reject);
      });

      await new Promise((resolve, reject) => {
        client.emit(
          "join_channel",
          { communityId: mockCommunity._id, channelId: "mentoring" },
          (ack) => {
            if (ack?.success) resolve();
            else reject(new Error(ack?.error || "Failed to join channel"));
          }
        );
      });

      const channelsUpdatedPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timed out waiting for channels_updated")),
          5000
        );
        client.once("channels_updated", (payload) => {
          clearTimeout(timer);
          resolve(payload);
        });
      });

      // Archive mentoring channel via HTTP
      const archRes = await fetch(
        `${baseUrl}/api/community/${mockCommunity._id}/channels/mentoring/archive`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${orgToken}`,
          },
          body: JSON.stringify({ isArchived: true }),
        }
      );
      assert.strictEqual(archRes.status, 200);

      const updateEvent = await channelsUpdatedPromise;
      assert.strictEqual(updateEvent.communityId, mockCommunity._id);
      assert.strictEqual(updateEvent.action, "archived");
      assert.strictEqual(updateEvent.channelId, "mentoring");
      assert.strictEqual(
        updateEvent.channels.find((c) => c.id === "mentoring")?.isArchived,
        true
      );

      // Typing in the archived channel is now rejected
      const socketErrPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timed out waiting for socket_error")),
          5000
        );
        client.once("socket_error", (payload) => {
          clearTimeout(timer);
          resolve(payload);
        });
      });
      client.emit("typing", { channelId: `${mockCommunity._id}_mentoring` });
      const errPayload = await socketErrPromise;
      assert.ok(
        errPayload.message.includes("Forbidden") ||
          errPayload.message.includes("archived")
      );
    } finally {
      client.disconnect();
    }
  });
});
