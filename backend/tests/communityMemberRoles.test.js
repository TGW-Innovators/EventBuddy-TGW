const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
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
const communityRouter = require("../routes/community");
const { errorHandler } = require("../utils/errorHandler");

describe("Community Member Role Management (Route, Auth, Socket, Concurrency)", () => {
  const JWT_SECRET = "test-community-roles-secret-32chars!";
  process.env.JWT_SECRET = JWT_SECRET;

  let app;
  let server;
  let baseUrl;
  let io;

  const mockUsers = {
    "user-admin": {
      _id: "user-admin",
      role: "admin",
      name: "Platform Admin",
      email: "admin@eventbuddy.test",
      isVerified: true,
    },
    "user-owner": {
      _id: "user-owner",
      role: "organizer",
      name: "Event Owner",
      email: "owner@eventbuddy.test",
      isVerified: true,
    },
    "user-other-org": {
      _id: "user-other-org",
      role: "organizer",
      name: "Other Organizer",
      email: "other@eventbuddy.test",
      isVerified: true,
    },
    "user-member-1": {
      _id: "user-member-1",
      role: "participant",
      name: "Alice Member",
      email: "alice@eventbuddy.test",
      isVerified: true,
    },
    "user-member-2": {
      _id: "user-member-2",
      role: "participant",
      name: "Bob Member",
      email: "bob@eventbuddy.test",
      isVerified: true,
    },
    "user-outsider": {
      _id: "user-outsider",
      role: "participant",
      name: "Outsider Eve",
      email: "eve@eventbuddy.test",
      isVerified: true,
    },
    "user-unverified": {
      _id: "user-unverified",
      role: "participant",
      name: "Unverified User",
      email: "unverified@eventbuddy.test",
      isVerified: false,
    },
  };

  let mockEvent;
  let mockCommunity;
  let registrationsByUser;
  let findOneAndUpdateOverride = null;

  const signToken = (userId) => jwt.sign({ id: userId }, JWT_SECRET);

  const cloneMember = (m) => ({
    user: typeof m.user === "object" ? m.user._id : m.user,
    role: m.role,
    joinedAt: m.joinedAt,
  });

  const makeCommunityDoc = (comm) => ({
    _id: comm._id,
    event: comm.event,
    name: comm.name,
    channels: comm.channels,
    members: comm.members.map((m) => ({ ...m })),
    async save() {
      comm.members = this.members.map(cloneMember);
      return this;
    },
    async populate(path) {
      if (path === "members.user") {
        this.members = this.members.map((m) => {
          const uid = typeof m.user === "object" ? m.user._id : m.user;
          const u = mockUsers[uid];
          return {
            ...m,
            user: u ? { _id: u._id, name: u.name, avatar: "", role: u.role } : m.user,
          };
        });
      }
      return this;
    },
  });

  const origUserFindById = User.findById;
  const origEventFindById = Event.findById;
  const origCommFindById = Community.findById;
  const origCommFindOne = Community.findOne;
  const origCommFindOneAndUpdate = Community.findOneAndUpdate;
  const origRegFindOne = Registration.findOne;
  const origMsgCreate = Message.create;
  const origPollCreate = Poll.create;

  before(async () => {
    User.findById = (id) => ({
      select: async () => mockUsers[id] || null,
    });

    Event.findById = (id) => ({
      select: async () => (id === mockEvent._id ? mockEvent : null),
    });

    Community.findById = (id) => ({
      populate: async (path) => {
        if (id === "comm-orphan") {
          return makeCommunityDoc({
            _id: "comm-orphan",
            event: null,
            name: "Orphan Community",
            channels: [{ id: "general", name: "general", type: "text" }],
            members: [],
          });
        }
        if (id !== mockCommunity._id) return null;
        const doc = makeCommunityDoc(mockCommunity);
        if (path === "event") {
          doc.event = mockEvent;
        }
        return doc;
      },
      select: () => ({
        populate: async () => (id === mockCommunity._id ? { ...makeCommunityDoc(mockCommunity), event: mockEvent } : null),
      }),
    });

    Community.findOne = (filter) => ({
      select: async () => {
        if (filter?.event === mockEvent._id) return makeCommunityDoc(mockCommunity);
        return null;
      },
    });

    Community.findOneAndUpdate = async (filter, update, options) => {
      if (findOneAndUpdateOverride) {
        return findOneAndUpdateOverride(filter, update, options);
      }
      if (filter._id !== mockCommunity._id) return null;
      const targetUserId = filter.members?.$elemMatch?.user;
      const disallowedRole = filter.members?.$elemMatch?.role?.$ne;
      const newRole = update?.$set?.["members.$.role"];

      const idx = mockCommunity.members.findIndex((m) => {
        const uid = typeof m.user === "object" ? m.user._id : m.user;
        return uid === targetUserId && (!disallowedRole || m.role !== disallowedRole);
      });
      if (idx === -1) return null;

      mockCommunity.members[idx].role = newRole;
      return makeCommunityDoc(mockCommunity);
    };

    Registration.findOne = async (query) => {
      if (!query || query.event !== mockEvent._id || query.status !== "registered") {
        return null;
      }
      const userId = query.$or?.find((c) => c.participant)?.participant;
      return registrationsByUser.has(userId)
        ? { _id: `reg-${userId}`, event: mockEvent._id, participant: userId, status: "registered" }
        : null;
    };

    Message.create = async (data) => ({
      _id: "msg-1",
      ...data,
      createdAt: new Date(),
      async populate() {
        return this;
      },
    });

    Poll.create = async (data) => ({
      _id: "poll-1",
      ...data,
      createdAt: new Date(),
      async populate() {
        return this;
      },
    });

    app = express();
    app.use(express.json());
    app.use("/api/community", communityRouter);
    app.use(errorHandler);

    server = http.createServer(app);
    io = initSocket(server);
    await io.redisReady;
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  beforeEach(() => {
    findOneAndUpdateOverride = null;
    mockEvent = {
      _id: "event-101",
      title: "HackFest",
      organizer: "user-owner",
      visibility: "public",
      status: "published",
      judges: [],
    };
    mockCommunity = {
      _id: "comm-101",
      event: "event-101",
      name: "HackFest Community",
      channels: [
        { id: "general", name: "general", type: "text" },
        { id: "announcements", name: "announcements", type: "announcement" },
      ],
      members: [
        { user: "user-owner", role: "admin", joinedAt: new Date() },
        { user: "user-member-1", role: "member", joinedAt: new Date() },
        { user: "user-member-2", role: "member", joinedAt: new Date() },
      ],
    };
    registrationsByUser = new Set(["user-member-1", "user-member-2"]);
  });

  after(async () => {
    try {
      if (io) {
        await new Promise((resolve) => io.close(resolve));
        const redisClients = io.redisClients || [];
        await Promise.all(
          redisClients.map((client) => (client.isOpen ? client.quit() : Promise.resolve()))
        );
      }
    } finally {
      User.findById = origUserFindById;
      Event.findById = origEventFindById;
      Community.findById = origCommFindById;
      Community.findOne = origCommFindOne;
      Community.findOneAndUpdate = origCommFindOneAndUpdate;
      Registration.findOne = origRegFindOne;
      Message.create = origMsgCreate;
      Poll.create = origPollCreate;
      server?.closeAllConnections?.();
      if (server?.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  });

  const patchRole = (communityId, userId, body, token) =>
    fetch(`${baseUrl}/api/community/${communityId}/members/${userId}/role`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

  test("Event owner can promote member to moderator and revoke back to member without PII", async () => {
    const promoteRes = await patchRole(
      "comm-101",
      "user-member-1",
      { role: "moderator" },
      signToken("user-owner")
    );
    assert.equal(promoteRes.status, 200);
    const promoted = await promoteRes.json();
    assert.equal(promoted.success, true);
    assert.equal(promoted.member.role, "moderator");
    assert.equal(promoted.member.user.email, undefined);

    // Promoted moderator can now post in announcement channel
    const msgRes = await fetch(
      `${baseUrl}/api/community/comm-101/channel/announcements/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${signToken("user-member-1")}`,
        },
        body: JSON.stringify({ content: "Moderator announcement" }),
      }
    );
    assert.equal(msgRes.status, 201);

    // Revoke moderator role back to member
    const revokeRes = await patchRole(
      "comm-101",
      "user-member-1",
      { role: "member" },
      signToken("user-owner")
    );
    assert.equal(revokeRes.status, 200);
    const revoked = await revokeRes.json();
    assert.equal(revoked.member.role, "member");

    // Demoted member is blocked from posting in announcement channel
    const blockedMsgRes = await fetch(
      `${baseUrl}/api/community/comm-101/channel/announcements/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${signToken("user-member-1")}`,
        },
        body: JSON.stringify({ content: "Should fail" }),
      }
    );
    assert.equal(blockedMsgRes.status, 403);
  });

  test("Platform admin can also promote/demote community members", async () => {
    const res = await patchRole(
      "comm-101",
      "user-member-1",
      { role: "moderator" },
      signToken("user-admin")
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.member.role, "moderator");
  });

  test("Rejects unauthenticated, unverified, non-owner organizers, and regular/moderator members", async () => {
    assert.equal((await patchRole("comm-101", "user-member-1", { role: "moderator" })).status, 401);
    assert.equal(
      (await patchRole("comm-101", "user-member-1", { role: "moderator" }, signToken("user-unverified"))).status,
      403
    );
    assert.equal(
      (await patchRole("comm-101", "user-member-1", { role: "moderator" }, signToken("user-other-org"))).status,
      403
    );
    assert.equal(
      (await patchRole("comm-101", "user-member-2", { role: "moderator" }, signToken("user-member-1"))).status,
      403
    );

    // Promote member-1, then verify even a moderator cannot promote/demote others
    mockCommunity.members[1].role = "moderator";
    assert.equal(
      (await patchRole("comm-101", "user-member-2", { role: "moderator" }, signToken("user-member-1"))).status,
      403
    );
  });

  test("Rejects assigning platform admin or invalid roles (400)", async () => {
    for (const badBody of [
      { role: "admin" },
      { role: "organizer" },
      { role: "superadmin" },
      { role: "" },
      {},
      { role: 123 },
    ]) {
      const res = await patchRole("comm-101", "user-member-1", badBody, signToken("user-owner"));
      assert.equal(res.status, 400);
    }
  });

  test("Prevents modifying/demoting protected event owner or community admin role (403)", async () => {
    const ownerRes = await patchRole(
      "comm-101",
      "user-owner",
      { role: "member" },
      signToken("user-admin")
    );
    assert.equal(ownerRes.status, 403);

    // Even if another member has protected 'admin' role in community.members, block modification
    mockCommunity.members.push({ user: "user-admin", role: "admin", joinedAt: new Date() });
    const adminMemberRes = await patchRole(
      "comm-101",
      "user-admin",
      { role: "member" },
      signToken("user-owner")
    );
    assert.equal(adminMemberRes.status, 403);
  });

  test("Returns 404 for missing community, orphan community, or non-member target user", async () => {
    assert.equal(
      (await patchRole("comm-missing", "user-member-1", { role: "moderator" }, signToken("user-owner"))).status,
      404
    );
    assert.equal(
      (await patchRole("comm-orphan", "user-member-1", { role: "moderator" }, signToken("user-owner"))).status,
      404
    );
    assert.equal(
      (await patchRole("comm-101", "user-outsider", { role: "moderator" }, signToken("user-owner"))).status,
      404
    );
  });

  test("Socket.IO: reconciles connected client permissions and emits role update events", async () => {
    const memberClient = Client(baseUrl, {
      auth: { token: signToken("user-member-1") },
      transports: ["websocket"],
    });
    const peerClient = Client(baseUrl, {
      auth: { token: signToken("user-member-2") },
      transports: ["websocket"],
    });

    await Promise.all([
      new Promise((resolve) => memberClient.on("connect", resolve)),
      new Promise((resolve) => peerClient.on("connect", resolve)),
    ]);

    try {
      const joinAck1 = await new Promise((resolve) =>
        memberClient.emit("join_channel", { communityId: "comm-101", channelId: "general" }, resolve)
      );
      assert.equal(joinAck1.success, true);
      assert.equal(joinAck1.role, "member");

      const joinAck2 = await new Promise((resolve) =>
        peerClient.emit("join_channel", { communityId: "comm-101", channelId: "general" }, resolve)
      );
      assert.equal(joinAck2.success, true);

      const roleUpdatedPromise = new Promise((resolve) =>
        memberClient.once("community_role_updated", resolve)
      );
      const memberRoleBroadcastPromise = new Promise((resolve) =>
        peerClient.once("community_member_role_updated", resolve)
      );

      const res = await patchRole(
        "comm-101",
        "user-member-1",
        { role: "moderator" },
        signToken("user-owner")
      );
      assert.equal(res.status, 200);

      const [roleEvent, broadcastEvent] = await Promise.all([
        roleUpdatedPromise,
        memberRoleBroadcastPromise,
      ]);

      assert.deepEqual(roleEvent, {
        communityId: "comm-101",
        userId: "user-member-1",
        role: "moderator",
      });
      assert.deepEqual(broadcastEvent, {
        communityId: "comm-101",
        userId: "user-member-1",
        role: "moderator",
      });

      // Re-joining announcements channel now reports moderator role
      const annAck = await new Promise((resolve) =>
        memberClient.emit("join_channel", { communityId: "comm-101", channelId: "announcements" }, resolve)
      );
      assert.equal(annAck.success, true);
      assert.equal(annAck.role, "moderator");

      // If registration is revoked before a role change reconciliation, socket is removed from channels
      registrationsByUser.delete("user-member-1");
      const revokedPromise = new Promise((resolve) =>
        memberClient.once("access_revoked", resolve)
      );
      const demoteRes = await patchRole(
        "comm-101",
        "user-member-1",
        { role: "member" },
        signToken("user-owner")
      );
      assert.equal(demoteRes.status, 200);
      const revokedPayload = await revokedPromise;
      assert.equal(revokedPayload.reason, "community_access_revoked");
    } finally {
      memberClient.disconnect();
      peerClient.disconnect();
    }
  });

  test("Concurrent role updates for distinct members do not clobber each other", async () => {
    const [res1, res2] = await Promise.all([
      patchRole("comm-101", "user-member-1", { role: "moderator" }, signToken("user-owner")),
      patchRole("comm-101", "user-member-2", { role: "moderator" }, signToken("user-owner")),
    ]);

    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);

    const role1 = mockCommunity.members.find((m) => m.user === "user-member-1")?.role;
    const role2 = mockCommunity.members.find((m) => m.user === "user-member-2")?.role;
    assert.equal(role1, "moderator");
    assert.equal(role2, "moderator");
  });

  test("Returns 409 Conflict when concurrent mutation invalidates the atomic update filter", async () => {
    findOneAndUpdateOverride = async (_filter, _update, _options) => null;

    const res = await patchRole(
      "comm-101",
      "user-member-1",
      { role: "moderator" },
      signToken("user-owner")
    );
    assert.equal(res.status, 409);
  });
});
