const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Event = require("../models/Event");
const Community = require("../models/Community");
const Message = require("../models/Message");
const Poll = require("../models/Poll");
const Announcement = require("../models/Announcement");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");

describe("Community & Announcement HTTP Route Authorization & PII Protection Tests", () => {
  const JWT_SECRET = "test-community-secret-32-chars-long!";
  process.env.JWT_SECRET = JWT_SECRET;

  let app;
  let server;
  let baseUrl;

  // In-memory mock database state
  const mockUsers = {
    "user-admin": {
      _id: "user-admin",
      role: "admin",
      name: "Admin User",
      email: "admin@eventbuddy.test",
      isVerified: true,
    },
    "user-organizer": {
      _id: "user-organizer",
      role: "organizer",
      name: "Organizer User",
      email: "organizer@eventbuddy.test",
      isVerified: true,
    },
    "user-other-org": {
      _id: "user-other-org",
      role: "organizer",
      name: "Other Organizer",
      email: "other@eventbuddy.test",
      isVerified: true,
    },
    "user-registered": {
      _id: "user-registered",
      role: "participant",
      name: "Registered Alice",
      email: "alice@eventbuddy.test",
      isVerified: true,
    },
    "user-shortlisted": {
      _id: "user-shortlisted",
      role: "participant",
      name: "Shortlisted Charlie",
      email: "charlie@eventbuddy.test",
      isVerified: true,
    },
    "user-unregistered": {
      _id: "user-unregistered",
      role: "participant",
      name: "Unregistered Bob",
      email: "bob@eventbuddy.test",
      isVerified: true,
    },
    "user-stale": {
      _id: "user-stale",
      role: "participant",
      name: "Stale User",
      email: "stale@eventbuddy.test",
      isVerified: true,
    },
  };

  const mockEvents = {
    "event-101": {
      _id: "event-101",
      title: "Tech Conclave 2026",
      organizer: "user-organizer",
      visibility: "public",
      status: "published",
      bannerUrl: "https://images.unsplash.com/banner.jpg",
      judges: [],
    },
    "event-draft-102": {
      _id: "event-draft-102",
      title: "Draft Conclave 2026",
      organizer: "user-organizer",
      visibility: "public",
      status: "draft",
      judges: [],
    },
    "event-cancelled-103": {
      _id: "event-cancelled-103",
      title: "Cancelled Conclave 2026",
      organizer: "user-organizer",
      visibility: "public",
      status: "cancelled",
      judges: [],
    },
  };

  const mockCommunity = {
    _id: "comm-101",
    event: mockEvents["event-101"],
    name: "Tech Conclave 2026 Community",
    description: "Official collaboration space",
    channels: [
      { id: "general", name: "general", type: "text" },
      { id: "announcements", name: "announcements", type: "announcement" },
    ],
    members: [
      {
        user: {
          _id: "user-organizer",
          name: "Organizer User",
          role: "organizer",
          avatar: "",
        },
        role: "admin",
        joinedAt: new Date(),
      },
      {
        user: {
          _id: "user-registered",
          name: "Registered Alice",
          role: "participant",
          avatar: "",
        },
        role: "member",
        joinedAt: new Date(),
      },
      {
        user: {
          _id: "user-stale",
          name: "Stale User",
          role: "participant",
          avatar: "",
        },
        role: "member",
        joinedAt: new Date(),
      },
    ],
    save: async function () {
      return this;
    },
    populate: async function (path, select) {
      if (path === "members.user") {
        this.members = this.members.map((m) => {
          const userId = m.user?._id || m.user;
          const u = mockUsers[userId?.toString()] || {
            _id: userId,
            name: "Test User",
            role: "participant",
          };
          return {
            ...m,
            user: {
              _id: u._id,
              name: u.name,
              role: u.role,
              avatar: "",
            },
          };
        });
      }
      return this;
    },
  };

  const mockDraftCommunity = {
    _id: "comm-draft-102",
    event: mockEvents["event-draft-102"],
    name: "Draft Community",
    channels: [{ id: "general", name: "general", type: "text" }],
    members: [
      {
        user: {
          _id: "user-registered",
          name: "Registered Alice",
          role: "participant",
        },
        role: "member",
      },
    ],
  };

  const mockOrphanCommunity = {
    _id: "comm-orphan-104",
    event: null,
    name: "Orphan Community",
    channels: [{ id: "general", name: "general", type: "text" }],
    members: [],
  };

  const mockMessages = [
    {
      _id: "msg-1",
      community: "comm-101",
      channel: "general",
      sender: {
        _id: "user-registered",
        name: "Registered Alice",
        role: "participant",
        avatar: "",
      },
      content: "Initial channel message",
      reactions: [],
      createdAt: new Date(),
      populate: async function () {
        return this;
      },
      save: async function () {
        return this;
      },
    },
  ];

  const mockPolls = [
    {
      _id: "poll-1",
      community: "comm-101",
      channel: "general",
      creator: {
        _id: "user-registered",
        name: "Registered Alice",
        avatar: "",
      },
      question: "Which topic first?",
      options: [
        { id: "opt_1", text: "Security", votes: [] },
        { id: "opt_2", text: "Performance", votes: [] },
      ],
      isClosed: false,
      createdAt: new Date(),
      populate: async function () {
        return this;
      },
      save: async function () {
        return this;
      },
    },
  ];

  const mockAnnouncements = [
    {
      _id: "ann-public-1",
      event: "event-101",
      title: "Public Event Schedule",
      body: "Welcome everyone to Tech Conclave 2026!",
      visibleTo: "all",
      priority: "normal",
      author: {
        _id: "user-organizer",
        name: "Organizer User",
        role: "organizer",
      },
      createdAt: new Date(),
    },
    {
      _id: "ann-registered-2",
      event: "event-101",
      title: "Registered Attendee Badge Info",
      body: "Pick up your badges at the registration desk.",
      visibleTo: "registered",
      priority: "important",
      author: {
        _id: "user-organizer",
        name: "Organizer User",
        role: "organizer",
      },
      createdAt: new Date(),
    },
    {
      _id: "ann-shortlisted-3",
      event: "event-101",
      title: "Finalist Pitch Room Assignment",
      body: "Shortlisted teams present in Hall B at 3 PM.",
      visibleTo: "shortlisted",
      priority: "urgent",
      author: {
        _id: "user-organizer",
        name: "Organizer User",
        role: "organizer",
      },
      createdAt: new Date(),
    },
    {
      _id: "ann-cancelled-4",
      event: "event-cancelled-103",
      title: "Event Cancellation Notice",
      body: "Regretfully this event has been cancelled.",
      visibleTo: "all",
      priority: "urgent",
      author: {
        _id: "user-organizer",
        name: "Organizer User",
        role: "organizer",
      },
      createdAt: new Date(),
    },
  ];

  const mockRegistrations = [
    {
      event: "event-101",
      participant: "user-registered",
      teamMembers: [],
      status: "registered",
    },
    {
      event: "event-cancelled-103",
      participant: "user-registered",
      teamMembers: [],
      status: "registered",
    },
    {
      event: "event-101",
      participant: "user-shortlisted",
      teamMembers: [],
      status: "registered",
    },
    {
      event: "event-101",
      participant: "user-stale",
      teamMembers: [],
      status: "cancelled",
    },
  ];

  const mockSubmissions = [
    {
      event: "event-101",
      participant: "user-shortlisted",
      teamMembers: [],
      shortlistStatus: "shortlisted",
      status: "shortlisted",
    },
  ];

  const makeQuery = (data) => {
    const promise = Promise.resolve(data);
    promise.select = () => promise;
    promise.populate = () => promise;
    promise.sort = () => promise;
    promise.limit = () => promise;
    return promise;
  };

  const originalUserFindById = User.findById;
  const originalEventFindById = Event.findById;
  const originalCommunityFindById = Community.findById;
  const originalCommunityFindOne = Community.findOne;
  const originalRegistrationFindOne = Registration.findOne;
  const originalRegistrationFind = Registration.find;
  const originalSubmissionFindOne = Submission.findOne;
  const originalSubmissionFind = Submission.find;
  const originalAnnouncementFind = Announcement.find;
  const originalAnnouncementCreate = Announcement.create;
  const originalMessageFind = Message.find;
  const originalMessageFindById = Message.findById;
  const originalMessageToggleReaction = Message.toggleReaction;
  const originalMessageCreate = Message.create;
  const originalPollFind = Poll.find;
  const originalPollFindById = Poll.findById;
  const originalPollCreate = Poll.create;
  const originalCastVote = Poll.castVote;

  before(async () => {
    User.findById = (id) => makeQuery(mockUsers[id?.toString()] || null);
    Event.findById = (id) => {
      const key = id?.toString();
      if (key === "__proto__" || key === "prototype" || key === "constructor") {
        return makeQuery(null);
      }
      return makeQuery(
        Object.prototype.hasOwnProperty.call(mockEvents, key) ? mockEvents[key] : null
      );
    };
    Community.findById = (id) => {
      if (id?.toString() === "comm-101") return makeQuery(mockCommunity);
      if (id?.toString() === "comm-draft-102") return makeQuery(mockDraftCommunity);
      if (id?.toString() === "comm-orphan-104") return makeQuery(mockOrphanCommunity);
      return makeQuery(null);
    };
    Community.findOne = (query) => {
      if (query.event && query.event.toString() === "event-101") {
        return makeQuery(mockCommunity);
      }
      if (query.event && query.event.toString() === "event-draft-102") {
        return makeQuery(mockDraftCommunity);
      }
      return makeQuery(null);
    };

    Registration.find = (filter) => {
      let filtered = mockRegistrations.filter((r) => {
        if (filter.event && filter.event.toString() !== r.event.toString()) return false;
        if (filter.status && filter.status !== r.status) return false;
        return true;
      });
      const populated = filtered.map((r) => ({
        ...r,
        participant: mockUsers[r.participant] ? {
          _id: mockUsers[r.participant]._id,
          name: mockUsers[r.participant].name,
          email: mockUsers[r.participant].email,
        } : null,
      }));
      return makeQuery(populated);
    };

    Submission.find = (filter) => {
      let filtered = mockSubmissions.filter((s) => {
        if (filter.event && filter.event.toString() !== s.event.toString()) return false;
        if (filter.$or) {
          const match = filter.$or.some((c) => {
            if (c.shortlistStatus && s.shortlistStatus === c.shortlistStatus) return true;
            if (c.status && c.status.$in && c.status.$in.includes(s.status)) return true;
            return false;
          });
          if (!match) return false;
        }
        return true;
      });
      const populated = filtered.map((s) => ({
        ...s,
        participant: mockUsers[s.participant] ? {
          _id: mockUsers[s.participant]._id,
          name: mockUsers[s.participant].name,
          email: mockUsers[s.participant].email,
        } : null,
      }));
      return makeQuery(populated);
    };

    Registration.findOne = (filter) => {
      const match = mockRegistrations.find((r) => {
        if (filter.event && filter.event.toString() !== r.event.toString()) return false;
        if (filter.status && typeof filter.status === "string" && filter.status !== r.status) return false;
        if (filter.$or) {
          const userMatches = filter.$or.some((clause) => {
            if (clause.participant && clause.participant.toString() === r.participant.toString()) return true;
            return false;
          });
          if (!userMatches) return false;
        }
        return true;
      });
      return makeQuery(match || null);
    };

    Submission.findOne = (filter) => {
      const match = mockSubmissions.find((s) => {
        if (filter.event && filter.event.toString() !== s.event.toString()) return false;
        if (filter.$and) {
          const participantMatch = filter.$and[0]?.$or?.some(
            (c) => c.participant && c.participant.toString() === s.participant.toString()
          );
          const statusMatch = filter.$and[1]?.$or?.some(
            (c) => c.shortlistStatus === s.shortlistStatus || (c.status && c.status.$in?.includes(s.status))
          );
          return participantMatch && statusMatch;
        }
        return true;
      });
      return makeQuery(match || null);
    };

    Announcement.find = (query) => {
      let filtered = mockAnnouncements.filter((a) => a.event === query.event);
      if (query.visibleTo && query.visibleTo.$in) {
        filtered = filtered.filter((a) => query.visibleTo.$in.includes(a.visibleTo));
      }
      return makeQuery(filtered);
    };

    Announcement.create = async (payload) => {
      const doc = {
        _id: `ann-${mockAnnouncements.length + 1}`,
        ...payload,
        author: {
          _id: payload.author,
          name: mockUsers[payload.author]?.name || "Organizer User",
          role: mockUsers[payload.author]?.role || "organizer",
        },
        createdAt: new Date(),
        populate: async function () {
          return this;
        },
      };
      mockAnnouncements.push(doc);
      return doc;
    };

    Message.find = () => makeQuery(mockMessages);
    Message.findById = (id) => {
      const msg = mockMessages.find((m) => m._id === id);
      return makeQuery(msg || null);
    };

    Message.toggleReaction = async(message , userId , emoji) => {
      const stored = mockMessages.find((m) => m._id === message._id);
      if (!stored) return null;

  let reaction = stored.reactions.find((r) => r.emoji === emoji);

  if (!reaction) {
    stored.reactions.push({ emoji, users: [userId] });
  } else {
    const alreadyReacted = reaction.users.includes(userId);

    if (alreadyReacted) {
      reaction.users = reaction.users.filter((id) => id !== userId);

      if (reaction.users.length === 0) {
        stored.reactions = stored.reactions.filter((r) => r !== reaction);
      }
    } else {
      reaction.users.push(userId);
    }
  }

  return stored;
};

    Message.create = async (payload) => {
      const doc = {
        _id: `msg-${mockMessages.length + 1}`,
        ...payload,
        reactions: [],
        createdAt: new Date(),
        populate: async function () {
          return this;
        },
        save: async function () {
          return this;
        },
      };
      mockMessages.push(doc);
      return doc;
    };

    Poll.find = () => makeQuery(mockPolls);
    Poll.findById = (id) => {
      const p = mockPolls.find((pol) => pol._id === id);
      return makeQuery(p || null);
    };
    Poll.castVote = async (poll, userId, optionId) => {
      const stored = mockPolls.find(p => p._id === poll._id);
      if (!stored || stored.isClosed || !stored.options.some(o => o.id === optionId)) return null;
      stored.options = stored.options.map(o => ({
        ...o,
        votes: [...o.votes.filter(v => v !== userId), ...(o.id === optionId ? [userId] : [])],
      }));
      return { ...stored, options: stored.options.map(o => ({ ...o, votes: [...o.votes] })) };
    };
    Poll.create = async (payload) => {
      const doc = {
        _id: `poll-${mockPolls.length + 1}`,
        ...payload,
        createdAt: new Date(),
        populate: async function () {
          return this;
        },
        save: async function () {
          return this;
        },
      };
      mockPolls.push(doc);
      return doc;
    };

    app = express();
    app.use(express.json());

    const communityRouter = require("../routes/community");
    const announcementsRouter = require("../routes/announcements");
    const eventsRouter = require("../routes/events");

    app.use("/api/community", communityRouter);
    app.use("/api/announcements", announcementsRouter);
    app.use("/api/events", eventsRouter);

    app.use((err, req, res, next) => {
      const status = err.statusCode || 500;
      res.status(status).json({
        success: false,
        message: err.message,
      });
    });

    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, () => {
        baseUrl = `http://localhost:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = originalUserFindById;
    Event.findById = originalEventFindById;
    Community.findById = originalCommunityFindById;
    Community.findOne = originalCommunityFindOne;
    Registration.findOne = originalRegistrationFindOne;
    Registration.find = originalRegistrationFind;
    Submission.findOne = originalSubmissionFindOne;
    Submission.find = originalSubmissionFind;
    Announcement.find = originalAnnouncementFind;
    Announcement.create = originalAnnouncementCreate;
    Message.find = originalMessageFind;
    Message.findById = originalMessageFindById;
    Message.toggleReaction = originalMessageToggleReaction;
    Message.create = originalMessageCreate;
    Poll.find = originalPollFind;
    Poll.findById = originalPollFindById;
    Poll.create = originalPollCreate;
    Poll.castVote = originalCastVote;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const getAuthHeader = (userId) => {
    const user = mockUsers[userId];
    const token = jwt.sign({ id: user._id, role: user.role }, JWT_SECRET, {
      expiresIn: "1h",
    });
    return { Authorization: `Bearer ${token}` };
  };

  // =========================================================================
  // SECTION 1: Announcement Visibility & Audience Separation (REST)
  // =========================================================================
  test("GET /api/announcements/event/:eventId: Public guest only retrieves 'all' announcements", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/event/event-101`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.success, true);
    assert.strictEqual(data.announcements.length, 1);
    assert.strictEqual(data.announcements[0].visibleTo, "all");
    // Explicit PII assertion: author email is absent
    assert.strictEqual(data.announcements[0].author.email, undefined);
  });

  test("GET /api/announcements/event/:eventId: Registered participant retrieves 'all' and 'registered' but NOT 'shortlisted'", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/event/event-101`, {
      headers: getAuthHeader("user-registered"),
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.announcements.length, 2);
    const visibilities = data.announcements.map((a) => a.visibleTo);
    assert.ok(visibilities.includes("all"));
    assert.ok(visibilities.includes("registered"));
    assert.ok(!visibilities.includes("shortlisted"));
  });

  test("GET /api/announcements/event/:eventId: Shortlisted finalist retrieves all 3 audience tiers", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/event/event-101`, {
      headers: getAuthHeader("user-shortlisted"),
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.announcements.length, 3);
    const visibilities = data.announcements.map((a) => a.visibleTo);
    assert.ok(visibilities.includes("all"));
    assert.ok(visibilities.includes("registered"));
    assert.ok(visibilities.includes("shortlisted"));
  });

  test("GET /api/announcements/event/:eventId: Event organizer retrieves all announcements", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/event/event-101`, {
      headers: getAuthHeader("user-organizer"),
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.announcements.length, 3);
  });

  test("GET /api/announcements/event/:eventId: BLOCKS public guest from draft event", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/event/event-draft-102`);
    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(data.message.includes("Draft events are not accessible"));
  });

  test("GET /api/announcements/event/:eventId: BLOCKS public guest from cancelled event", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/event/event-cancelled-103`);
    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(data.message.includes("Cancelled events are not accessible"));
  });

  // =========================================================================
  // SECTION 2: Live-Push Ownership & Broadcast Validation
  // =========================================================================
  test("POST /api/announcements/live-push: BLOCKS non-owner organizer from broadcasting to other event", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/live-push`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-other-org"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        eventId: "event-101",
        title: "Malicious Cross-Tenant Broadcast",
      }),
    });
    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(data.message.includes("not authorized to broadcast live announcements"));
  });

  test("POST /api/announcements/live-push: PERMITS event owner organizer", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/live-push`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-organizer"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        eventId: "event-101",
        title: "Legitimate Live Push",
        body: "Starting now in Main Arena",
        visibleTo: "all",
      }),
    });
    assert.strictEqual(res.status, 201);
    const data = await res.json();
    assert.strictEqual(data.success, true);
    assert.strictEqual(data.announcement.title, "Legitimate Live Push");
    // Explicit PII assertion: author email is absent
    assert.strictEqual(data.announcement.author.email, undefined);
  });

  test("POST /api/announcements/live-push: REJECTS broadcast to nonexistent event", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/live-push`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-organizer"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        eventId: "nonexistent-event-999",
        title: "Should Fail",
      }),
    });
    assert.strictEqual(res.status, 404);
  });

  // =========================================================================
  // SECTION 3: Community HTTP Routes, Reactions, Polls & PII Protection
  // =========================================================================
  test("GET /api/community/event/:eventId: Sanitizes member list without email PII", async () => {
    const res = await fetch(`${baseUrl}/api/community/event/event-101`, {
      headers: getAuthHeader("user-registered"),
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.success, true);
    // Assert no email fields in members
    data.community.members.forEach((m) => {
      assert.strictEqual(m.user.email, undefined);
      assert.ok(m.user.name);
      assert.ok(m.user.role);
    });
  });

  test("POST /messages/:messageId/react: BLOCKS unregistered user from reacting", async () => {
    const res = await fetch(`${baseUrl}/api/community/messages/msg-1/react`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-unregistered"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ emoji: "🚀" }),
    });
    assert.strictEqual(res.status, 403);
  });

  test("POST /messages/:messageId/react: PERMITS registered member to toggle emoji reaction", async () => {
    const res = await fetch(`${baseUrl}/api/community/messages/msg-1/react`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-registered"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ emoji: "🚀" }),
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.success, true);
    assert.ok(data.reactions.some((r) => r.emoji === "🚀"));
  });

  test("GET .../polls: BLOCKS unregistered user and PERMITS authorized member without email PII", async () => {
    // Blocked
    const resBlocked = await fetch(
      `${baseUrl}/api/community/comm-101/channel/general/polls`,
      { headers: getAuthHeader("user-unregistered") }
    );
    assert.strictEqual(resBlocked.status, 403);

    // Permitted
    const resAllowed = await fetch(
      `${baseUrl}/api/community/comm-101/channel/general/polls`,
      { headers: getAuthHeader("user-registered") }
    );
    assert.strictEqual(resAllowed.status, 200);
    const data = await resAllowed.json();
    assert.strictEqual(data.success, true);
    data.polls.forEach((p) => {
      assert.strictEqual(p.creator.email, undefined);
    });
  });

  test("POST /polls/:pollId/vote: BLOCKS unregistered user and PERMITS registered member", async () => {
    // Blocked
    const resBlocked = await fetch(`${baseUrl}/api/community/polls/poll-1/vote`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-unregistered"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ optionId: "opt_1" }),
    });
    assert.strictEqual(resBlocked.status, 403);

    // Permitted
    const resAllowed = await fetch(`${baseUrl}/api/community/polls/poll-1/vote`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-registered"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ optionId: "opt_1" }),
    });
    assert.strictEqual(resAllowed.status, 200);
    const data = await resAllowed.json();
    assert.strictEqual(data.success, true);
    assert.strictEqual(data.poll.creator.email, undefined);
  });
  // =========================================================================
  // SECTION 4: Phase 1.2 Audience Email Delivery, Revocation & Strict Validation
  // =========================================================================
  test("Finding A (Email Recipients): getAnnouncementEmailRecipients strictly partitions shortlisted vs registered", async () => {
    const { getAnnouncementEmailRecipients } = require("../routes/announcements");

    // Shortlisted audience: ONLY shortlisted finalist receives email
    const shortlistedRecipients = await getAnnouncementEmailRecipients("event-101", "shortlisted");
    assert.strictEqual(shortlistedRecipients.length, 1);
    assert.strictEqual(shortlistedRecipients[0].email, "charlie@eventbuddy.test");
    assert.strictEqual(shortlistedRecipients[0].name, "Shortlisted Charlie");

    // Registered audience: ALL confirmed registered participants receive email
    const registeredRecipients = await getAnnouncementEmailRecipients("event-101", "registered");
    assert.strictEqual(registeredRecipients.length, 2);
    const registeredEmails = registeredRecipients.map((r) => r.email);
    assert.ok(registeredEmails.includes("alice@eventbuddy.test"));
    assert.ok(registeredEmails.includes("charlie@eventbuddy.test"));
    // Stale/cancelled user is NOT in the recipient list
    assert.ok(!registeredEmails.includes("stale@eventbuddy.test"));

    // 'all' audience: follow registered policy for email broadcast
    const allRecipients = await getAnnouncementEmailRecipients("event-101", "all");
    assert.strictEqual(allRecipients.length, 2);

    // Verify non-shortlisted participant NEVER receives shortlisted announcement email
    assert.ok(!shortlistedRecipients.some((r) => r.email === "alice@eventbuddy.test"));
  });

  test("Finding E (Authentication): optionalAuth REJECTS invalid or expired Bearer tokens with 401", async () => {
    // Malformed token
    const resInvalid = await fetch(`${baseUrl}/api/announcements/event/event-101`, {
      headers: { Authorization: "Bearer malformed.invalid.token" },
    });
    assert.strictEqual(resInvalid.status, 401);
    const dataInvalid = await resInvalid.json();
    assert.ok(dataInvalid.message.includes("Not authorized, token expired or invalid"));

    // Expired token
    const expiredToken = jwt.sign(
      { id: "user-registered", role: "participant" },
      JWT_SECRET,
      { expiresIn: -10 }
    );
    const resExpired = await fetch(`${baseUrl}/api/announcements/event/event-101`, {
      headers: { Authorization: "Bearer " + expiredToken },
    });
    assert.strictEqual(resExpired.status, 401);

    // Genuine unauthenticated guest continues to work (200)
    const resGuest = await fetch(`${baseUrl}/api/announcements/event/event-101`);
    assert.strictEqual(resGuest.status, 200);
  });

  test("Finding E (Audience Validation): REJECTS unsupported visibleTo values with 400 Bad Request", async () => {
    // POST /api/announcements/event/:eventId with invalid visibleTo
    const resCreate = await fetch(`${baseUrl}/api/announcements/event/event-101`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-organizer"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Invalid Audience Post",
        body: "Test body content",
        visibleTo: "unsupported_audience",
      }),
    });
    assert.strictEqual(resCreate.status, 400);
    const dataCreate = await resCreate.json();
    assert.ok(dataCreate.message.includes("Invalid audience: visibleTo must be 'all', 'registered', or 'shortlisted'"));

    // POST /api/announcements/live-push with invalid visibleTo
    const resLive = await fetch(`${baseUrl}/api/announcements/live-push`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-organizer"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        eventId: "event-101",
        title: "Invalid Audience Live Push",
        visibleTo: "super_secret",
      }),
    });
    assert.strictEqual(resLive.status, 400);
    const dataLive = await resLive.json();
    assert.ok(dataLive.message.includes("Invalid audience: visibleTo must be 'all', 'registered', or 'shortlisted'"));
  });

  test("Finding B (Revocation): Stale community member with cancelled registration is BLOCKED from channel access", async () => {
    // user-stale is present in mockCommunity.members, but their registration was cancelled
    const res = await fetch(`${baseUrl}/api/community/messages/msg-1/react`, {
      method: "POST",
      headers: {
        ...getAuthHeader("user-stale"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ emoji: "👍" }),
    });
    assert.strictEqual(res.status, 403);
    const data = await res.json();
    assert.ok(
      data.message.includes("Active confirmed registration is required") ||
      data.message.includes("stale") ||
      data.message.includes("Forbidden")
    );
  });

  test("Finding C (Draft Enforced First): Draft event blocks existing community member", async () => {
    const { verifyCommunityChannelAccess } = require("../socket");
    const check = await verifyCommunityChannelAccess(
      "comm-draft-102",
      "general",
      mockUsers["user-registered"]
    );
    assert.strictEqual(check.allowed, false);
    assert.strictEqual(check.status, 403);
    assert.ok(check.reason.includes("Draft events are not accessible"));
  });

  // =========================================================================
  // SECTION 5: Phase A Residual Security Consistency Tests (A1, A3, A4)
  // =========================================================================
  test("A1 (Shortlist Status Transitions): demotions clear shortlistStatus cleanly without contradictions", () => {
    const {
      applySubmissionStatusTransition,
      isSubmissionShortlisted,
    } = require("../routes/submissions");

    // Winner preserves shortlisted status
    const sub = { status: "shortlisted", shortlistStatus: "shortlisted" };
    let tr = applySubmissionStatusTransition(sub, "winner");
    assert.strictEqual(sub.status, "winner");
    assert.strictEqual(sub.shortlistStatus, "shortlisted");
    assert.strictEqual(tr.lostShortlist, false);
    assert.strictEqual(isSubmissionShortlisted(sub), true);

    // Winner -> shortlisted keeps eligibility
    tr = applySubmissionStatusTransition(sub, "shortlisted");
    assert.strictEqual(sub.shortlistStatus, "shortlisted");
    assert.strictEqual(tr.lostShortlist, false);

    // Shortlisted -> under_review clears shortlistStatus to pending (not rejected) and signals loss
    tr = applySubmissionStatusTransition(sub, "under_review");
    assert.strictEqual(sub.status, "under_review");
    assert.strictEqual(sub.shortlistStatus, "pending");
    assert.strictEqual(tr.lostShortlist, true);
    assert.strictEqual(isSubmissionShortlisted(sub), false);

    // Winner -> submitted clears shortlistStatus to pending and signals loss
    const winnerSub = { status: "winner", shortlistStatus: "shortlisted" };
    tr = applySubmissionStatusTransition(winnerSub, "submitted");
    assert.strictEqual(winnerSub.status, "submitted");
    assert.strictEqual(winnerSub.shortlistStatus, "pending");
    assert.strictEqual(tr.lostShortlist, true);
    assert.strictEqual(isSubmissionShortlisted(winnerSub), false);

    // Shortlisted -> rejected sets shortlistStatus to rejected and signals loss
    const rejSub = { status: "shortlisted", shortlistStatus: "shortlisted" };
    tr = applySubmissionStatusTransition(rejSub, "rejected");
    assert.strictEqual(rejSub.status, "rejected");
    assert.strictEqual(rejSub.shortlistStatus, "rejected");
    assert.strictEqual(tr.lostShortlist, true);
    assert.strictEqual(isSubmissionShortlisted(rejSub), false);

    // Rejected -> winner restores shortlistStatus to shortlisted cleanly
    applySubmissionStatusTransition(rejSub, "winner");
    assert.strictEqual(rejSub.shortlistStatus, "shortlisted");
    assert.strictEqual(isSubmissionShortlisted(rejSub), true);
  });

  test("A3 (Cancelled Event Policy): blocks authenticated unregistered viewer from cancelled public announcements and event details", async () => {
    // Announcements: unregistered viewer blocked (403)
    const annUnreg = await fetch(`${baseUrl}/api/announcements/event/event-cancelled-103`, {
      headers: getAuthHeader("user-unregistered"),
    });
    assert.strictEqual(annUnreg.status, 403);

    // Announcements: confirmed registered attendee allowed (200)
    const annReg = await fetch(`${baseUrl}/api/announcements/event/event-cancelled-103`, {
      headers: getAuthHeader("user-registered"),
    });
    assert.strictEqual(annReg.status, 200);
    const annData = await annReg.json();
    assert.strictEqual(annData.announcements.length, 1);

    // Announcements: organizer allowed (200)
    const annOrg = await fetch(`${baseUrl}/api/announcements/event/event-cancelled-103`, {
      headers: getAuthHeader("user-organizer"),
    });
    assert.strictEqual(annOrg.status, 200);

    // Event detail: guest blocked (403) & authenticated unregistered blocked (403)
    const evGuest = await fetch(`${baseUrl}/api/events/event-cancelled-103`);
    assert.strictEqual(evGuest.status, 403);
    const evUnreg = await fetch(`${baseUrl}/api/events/event-cancelled-103`, {
      headers: getAuthHeader("user-unregistered"),
    });
    assert.strictEqual(evUnreg.status, 403);

    // Event detail: confirmed attendee & organizer allowed (200)
    const evReg = await fetch(`${baseUrl}/api/events/event-cancelled-103`, {
      headers: getAuthHeader("user-registered"),
    });
    assert.strictEqual(evReg.status, 200);
    const evOrg = await fetch(`${baseUrl}/api/events/event-cancelled-103`, {
      headers: getAuthHeader("user-organizer"),
    });
    assert.strictEqual(evOrg.status, 200);

    // Community: confirmed attendee still blocked on cancelled event (403, organizer/admin only)
    const commReg = await fetch(`${baseUrl}/api/community/event/event-cancelled-103`, {
      headers: getAuthHeader("user-registered"),
    });
    assert.strictEqual(commReg.status, 403);
  });

  test("A4 (Orphan Community & Protected Boundaries): fails safely when Community has no Event and blocks stale member across all channel endpoints", async () => {
    const { verifyCommunityChannelAccess } = require("../socket");
    const orphanRes = await verifyCommunityChannelAccess(
      "comm-orphan-104",
      "general",
      mockUsers["user-admin"]
    );
    assert.strictEqual(orphanRes.allowed, false);
    assert.strictEqual(orphanRes.status, 404);
    assert.ok(orphanRes.reason.includes("Associated event"));

    // Stale member blocked on message history, message post, and poll creation
    const msgHistRes = await fetch(
      `${baseUrl}/api/community/comm-101/channel/general/messages`,
      { headers: getAuthHeader("user-stale") }
    );
    assert.strictEqual(msgHistRes.status, 403);

    const msgPostRes = await fetch(
      `${baseUrl}/api/community/comm-101/channel/general/messages`,
      {
        method: "POST",
        headers: {
          ...getAuthHeader("user-stale"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: "Should fail" }),
      }
    );
    assert.strictEqual(msgPostRes.status, 403);

    const pollCreateRes = await fetch(
      `${baseUrl}/api/community/comm-101/channel/general/polls`,
      {
        method: "POST",
        headers: {
          ...getAuthHeader("user-stale"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ question: "Poll?", options: ["A", "B"] }),
      }
    );
    assert.strictEqual(pollCreateRes.status, 403);
  });

  test("POST /api/community/:communityId/channel/:channelId/polls validates question, options, duplicates, limits, and expiresAt", async () => {
    const postPoll = (body) =>
      fetch(`${baseUrl}/api/community/comm-101/channel/general/polls`, {
        method: "POST",
        headers: {
          ...getAuthHeader("user-registered"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

    // Empty / non-string / oversized question
    assert.strictEqual((await postPoll({ question: "   ", options: ["A", "B"] })).status, 400);
    assert.strictEqual((await postPoll({ question: 123, options: ["A", "B"] })).status, 400);
    assert.strictEqual((await postPoll({ question: "q".repeat(301), options: ["A", "B"] })).status, 400);

    // Empty, whitespace-only, non-string, oversized, duplicate, and excessive options
    assert.strictEqual((await postPoll({ question: "Best track?", options: ["AI", ""] })).status, 400);
    assert.strictEqual((await postPoll({ question: "Best track?", options: ["AI", "   "] })).status, 400);
    assert.strictEqual((await postPoll({ question: "Best track?", options: ["AI", 42] })).status, 400);
    assert.strictEqual((await postPoll({ question: "Best track?", options: ["AI", "x".repeat(101)] })).status, 400);
    assert.strictEqual((await postPoll({ question: "Best track?", options: ["AI", " ai "] })).status, 400);
    assert.strictEqual(
      (await postPoll({
        question: "Too many?",
        options: Array.from({ length: 11 }, (_, i) => `Opt ${i + 1}`),
      })).status,
      400
    );

    // Invalid expiresAt
    assert.strictEqual(
      (await postPoll({ question: "Best track?", options: ["AI", "Web"], expiresAt: "not-a-date" })).status,
      400
    );
    assert.strictEqual(
      (await postPoll({ question: "Best track?", options: ["AI", "Web"], expiresAt: 12345 })).status,
      400
    );
    for (const impossibleDate of ["2026-02-30", "2026-04-31T10:00:00Z", "2025-02-29"]) {
      assert.strictEqual(
        (await postPoll({ question: "Best track?", options: ["AI", "Web"], expiresAt: impossibleDate })).status,
        400
      );
    }

    // Timezone-naive date-times are ambiguous: the same payload would mean
    // different instants on servers in different timezones, so reject them.
    for (const naiveDateTime of [
      "2030-01-01T12:00:00",
      "2030-01-01T12:00",
      "2030-01-01 12:00:00",
    ]) {
      assert.strictEqual(
        (await postPoll({ question: "Best track?", options: ["AI", "Web"], expiresAt: naiveDateTime })).status,
        400,
        naiveDateTime
      );
    }

    // Out-of-range UTC offsets are invalid too.
    for (const invalidOffset of ["2030-01-01T12:00:00+24:00", "2030-01-01T12:00:00+05:60"]) {
      assert.strictEqual(
        (await postPoll({ question: "Best track?", options: ["AI", "Web"], expiresAt: invalidOffset })).status,
        400,
        invalidOffset
      );
    }

    // Explicit offsets resolve to one instant regardless of server timezone:
    // 17:30 at +05:30 and 07:00 at -05:00 are both 12:00 UTC.
    for (const [expiresAt, expected] of [
      ["2030-01-01T17:30:00+05:30", "2030-01-01T12:00:00.000Z"],
      ["2030-01-01T07:00:00-05:00", "2030-01-01T12:00:00.000Z"],
      ["2030-01-01", "2030-01-01T00:00:00.000Z"],
    ]) {
      const res = await postPoll({ question: "Best track?", options: ["AI", "Web"], expiresAt });
      assert.strictEqual(res.status, 201, expiresAt);
      const json = await res.json();
      assert.strictEqual(json.poll.expiresAt, expected, expiresAt);
    }

    // Past expiresAt must be rejected without persisting a Poll document (#372)
    const originalPollCreate = Poll.create;
    let pollCreateCalls = 0;
    Poll.create = async (...args) => {
      pollCreateCalls += 1;
      return originalPollCreate.apply(Poll, args);
    };
    try {
      const pastRes = await postPoll({
        question: "Best track?",
        options: ["AI", "Web"],
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      assert.strictEqual(pastRes.status, 400);
      assert.strictEqual(pollCreateCalls, 0);
    } finally {
      Poll.create = originalPollCreate;
    }

    // Valid non-expiring payload (expiresAt omitted or null)
    for (const nonExpiringBody of [
      { question: "Open poll?", options: ["Yes", "No"] },
      { question: "Null expiry?", options: ["Yes", "No"], expiresAt: null },
    ]) {
      const nonExpRes = await postPoll(nonExpiringBody);
      assert.strictEqual(nonExpRes.status, 201);
      const nonExpJson = await nonExpRes.json();
      assert.strictEqual(nonExpJson.poll.expiresAt, null);
    }

    // Valid future payload
    const validRes = await postPoll({
      question: "  Best track?  ",
      options: ["  AI  ", "  Web  "],
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
    assert.strictEqual(validRes.status, 201);
    const validJson = await validRes.json();
    assert.strictEqual(validJson.poll.question, "Best track?");
    assert.deepStrictEqual(
      validJson.poll.options.map((o) => o.text),
      ["AI", "Web"]
    );
  });

  test("validatePollPayload enforces strictly future expiresAt with injectable clock (#372)", () => {
    const communityRouter = require("../routes/community");
    const fixedNow = Date.parse("2030-06-15T12:00:00.000Z");
    const base = { question: "Pick one", options: ["Alpha", "Beta"] };

    // Past instant (1 ms before now) rejected
    const pastResult = communityRouter.validatePollPayload(
      { ...base, expiresAt: new Date(fixedNow - 1).toISOString() },
      { now: fixedNow }
    );
    assert.match(pastResult.error, /future/i);

    // Exact boundary (equal to now) rejected to match isPollExpired (<= now)
    const boundaryResult = communityRouter.validatePollPayload(
      { ...base, expiresAt: new Date(fixedNow).toISOString() },
      { now: fixedNow }
    );
    assert.match(boundaryResult.error, /future/i);

    // Future instant (1 ms after now) accepted
    const futureIso = new Date(fixedNow + 1).toISOString();
    const futureResult = communityRouter.validatePollPayload(
      { ...base, expiresAt: futureIso },
      { now: fixedNow }
    );
    assert.strictEqual(futureResult.error, undefined);
    assert.strictEqual(futureResult.expiresAt.toISOString(), futureIso);

    // Timezone-naive date-time rejected even when chronologically in the future
    const naiveResult = communityRouter.validatePollPayload(
      { ...base, expiresAt: "2030-06-15T18:00:00" },
      { now: fixedNow }
    );
    assert.match(naiveResult.error, /UTC offset/i);

    // Non-expiring values remain valid
    for (const omitted of [undefined, null, ""]) {
      const openResult = communityRouter.validatePollPayload(
        { ...base, expiresAt: omitted },
        { now: fixedNow }
      );
      assert.strictEqual(openResult.error, undefined);
      assert.strictEqual(openResult.expiresAt, null);
    }
  });
});

describe("Community Channel Message History Pagination Tests (#112)", () => {
  const getJwtSecret = () => {
    if (!process.env.JWT_SECRET) {
      process.env.JWT_SECRET = "test-community-secret-32-chars-long!";
    }
    return process.env.JWT_SECRET;
  };

  let server;
  let baseUrl;
  let storedMessages = [];

  const mockUsers = {
    "user-org": {
      _id: "user-org",
      role: "organizer",
      name: "Organizer User",
      email: "org@eventbuddy.test",
      isVerified: true,
    },
    "user-member": {
      _id: "user-member",
      role: "participant",
      name: "Participant Alice",
      email: "alice@eventbuddy.test",
      isVerified: true,
    },
    "user-unreg": {
      _id: "user-unreg",
      role: "participant",
      name: "Unregistered Bob",
      email: "bob@eventbuddy.test",
      isVerified: true,
    },
  };

  const mockEvent = {
    _id: "evt-msg-1",
    title: "Chat Pagination Event",
    organizer: "user-org",
    visibility: "public",
    status: "published",
    judges: [],
  };

  const mockCommunity = {
    _id: "comm-msg-1",
    event: mockEvent,
    name: "Pagination Community",
    channels: [
      { id: "general", name: "general", type: "text" },
      { id: "announcements", name: "announcements", type: "announcement" },
    ],
    members: [],
    save: async function () {
      return this;
    },
  };

  const orig = {
    UserFindById: User.findById,
    CommunityFindById: Community.findById,
    RegistrationFindOne: Registration.findOne,
    MessageFind: Message.find,
  };

  const objectIdHex = (n) => n.toString(16).padStart(24, "0");

  function makeMessageQuery(filter = {}) {
    let sortSpec = null;
    let limitNum = null;
    const populateCalls = [];

    const matchesBranch = (msg, branch) => {
      if (branch.createdAt?.$lt) {
        if (!(new Date(msg.createdAt).getTime() < new Date(branch.createdAt.$lt).getTime())) {
          return false;
        }
      } else if (branch.createdAt !== undefined) {
        if (new Date(msg.createdAt).getTime() !== new Date(branch.createdAt).getTime()) {
          return false;
        }
      }
      if (branch._id?.$lt) {
        if (!(String(msg._id) < String(branch._id.$lt))) {
          return false;
        }
      }
      return true;
    };

    const execute = async () => {
      let rows = storedMessages.filter((msg) => {
        if (filter.community && String(msg.community) !== String(filter.community)) {
          return false;
        }
        if (filter.channel && msg.channel !== filter.channel) {
          return false;
        }
        if (filter.createdAt?.$lte) {
          if (new Date(msg.createdAt).getTime() > new Date(filter.createdAt.$lte).getTime()) {
            return false;
          }
        }
        if (Array.isArray(filter.$or)) {
          if (!filter.$or.some((branch) => matchesBranch(msg, branch))) {
            return false;
          }
        }
        return true;
      });

      rows = rows.map((r) => {
        const populated = { ...r };
        if (populateCalls.some((p) => p.path === "sender" && p.select === "name avatar role")) {
          const senderId = typeof r.sender === "string" ? r.sender : r.sender?._id;
          const u = mockUsers[senderId];
          if (u) {
            populated.sender = { _id: u._id, name: u.name, avatar: "", role: u.role };
          }
        }
        if (populateCalls.some((p) => p.path === "replyTo" && p.select === "content sender") && r.replyTo) {
          const parent = storedMessages.find((m) => String(m._id) === String(r.replyTo));
          if (parent) {
            populated.replyTo = { _id: parent._id, content: parent.content, sender: parent.sender };
          }
        }
        return populated;
      });

      if (sortSpec) {
        rows.sort((a, b) => {
          if (sortSpec.createdAt) {
            const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            if (diff !== 0) return diff * sortSpec.createdAt;
          }
          if (sortSpec._id) {
            const cmp = String(a._id) < String(b._id) ? -1 : String(a._id) > String(b._id) ? 1 : 0;
            if (cmp !== 0) return cmp * sortSpec._id;
          }
          return 0;
        });
      }

      if (typeof limitNum === "number") {
        rows = rows.slice(0, limitNum);
      }

      return rows;
    };

    const q = {
      select: () => q,
      populate: (path, select) => {
        populateCalls.push({ path, select });
        return q;
      },
      sort: (spec) => {
        sortSpec = spec;
        return q;
      },
      limit: (n) => {
        limitNum = n;
        return q;
      },
      then: (resolve, reject) => execute().then(resolve, reject),
      catch: (reject) => execute().catch(reject),
    };
    return q;
  }

  const authHeaders = (userId) => ({
    Authorization: `Bearer ${jwt.sign({ id: userId }, getJwtSecret(), { expiresIn: "1h" })}`,
  });

  before(async () => {
    getJwtSecret();
    User.findById = (id) => {
      const q = Promise.resolve(mockUsers[id?.toString()] || null);
      q.select = () => q;
      return q;
    };
    Community.findById = (id) => {
      const result = id?.toString() === "comm-msg-1" ? mockCommunity : null;
      const q = Promise.resolve(result);
      q.populate = () => q;
      return q;
    };
    Registration.findOne = (filter) => {
      const participant = filter.$or?.some(
        (c) => c.participant && c.participant.toString() === "user-member"
      );
      const q = Promise.resolve(
        participant ? { event: "evt-msg-1", participant: "user-member", status: "registered" } : null
      );
      q.select = () => q;
      return q;
    };
    Message.find = (filter) => makeMessageQuery(filter);

    const app = express();
    app.use(express.json());
    app.use("/api/community", require("../routes/community"));
    app.use((err, req, res, next) => {
      res.status(err.statusCode || 500).json({
        success: false,
        message: err.message,
      });
    });

    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    storedMessages = [];
    mockCommunity.members = [];
  });

  after(async () => {
    User.findById = orig.UserFindById;
    Community.findById = orig.CommunityFindById;
    Registration.findOne = orig.RegistrationFindOne;
    Message.find = orig.MessageFind;
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("Message schema defines compound index on { community: 1, channel: 1, createdAt: -1, _id: -1 }", () => {
    const indexes = Message.schema.indexes();
    const hasIndex = indexes.some(
      ([fields]) =>
        fields.community === 1 &&
        fields.channel === 1 &&
        fields.createdAt === -1 &&
        fields._id === -1
    );
    assert.strictEqual(hasIndex, true);
  });

  test("loads the latest 50 messages by default in chronological order when channel has > 50 messages", async () => {
    const baseTime = Date.UTC(2026, 0, 1, 10, 0, 0);
    // Insert 75 messages out of order to ensure DB sorting (not array insertion order) determines results
    for (let i = 1; i <= 75; i++) {
      storedMessages.push({
        _id: objectIdHex(i),
        community: "comm-msg-1",
        channel: "general",
        sender: { _id: "user-member", name: "Participant Alice", role: "participant", avatar: "" },
        content: `Message ${i}`,
        reactions: [],
        createdAt: new Date(baseTime + i * 1000),
      });
    }
    storedMessages.reverse();

    // Unrelated channel messages must not leak into general
    storedMessages.push({
      _id: objectIdHex(999),
      community: "comm-msg-1",
      channel: "announcements",
      sender: { _id: "user-org", name: "Organizer User", role: "organizer", avatar: "" },
      content: "Announcement message",
      reactions: [],
      createdAt: new Date(baseTime + 999 * 1000),
    });

    const res = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages`,
      { headers: authHeaders("user-member") }
    );
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.success, true);
    assert.strictEqual(data.messages.length, 50);
    assert.strictEqual(data.messages[0].content, "Message 26");
    assert.strictEqual(data.messages[49].content, "Message 75");
    assert.strictEqual(data.messages[0].sender.email, undefined);
    assert.strictEqual(data.messages[0].sender.name, "Participant Alice");
    assert.deepStrictEqual(data.pagination.limit, 50);
    assert.strictEqual(data.pagination.hasMore, true);
    assert.strictEqual(typeof data.pagination.nextCursor, "string");
    assert.ok(data.pagination.nextCursor.length > 0);
  });

  test("paginates older history via before cursor without duplicates or skips and resolves exact end", async () => {
    const baseTime = Date.UTC(2026, 0, 1, 12, 0, 0);
    // Exact multiple of page size: 100 messages with limit=50
    for (let i = 1; i <= 100; i++) {
      storedMessages.push({
        _id: objectIdHex(i),
        community: "comm-msg-1",
        channel: "general",
        sender: { _id: "user-member", name: "Participant Alice", role: "participant", avatar: "" },
        content: `Msg ${i}`,
        reactions: [],
        createdAt: new Date(baseTime + i * 1000),
      });
    }

    const page1Res = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=50`,
      { headers: authHeaders("user-member") }
    );
    assert.strictEqual(page1Res.status, 200);
    const page1 = await page1Res.json();
    assert.strictEqual(page1.messages.length, 50);
    assert.strictEqual(page1.messages[0].content, "Msg 51");
    assert.strictEqual(page1.messages[49].content, "Msg 100");
    assert.strictEqual(page1.pagination.hasMore, true);
    assert.ok(page1.pagination.nextCursor);

    const page2Res = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=50&before=${encodeURIComponent(page1.pagination.nextCursor)}`,
      { headers: authHeaders("user-member") }
    );
    assert.strictEqual(page2Res.status, 200);
    const page2 = await page2Res.json();
    assert.strictEqual(page2.messages.length, 50);
    assert.strictEqual(page2.messages[0].content, "Msg 1");
    assert.strictEqual(page2.messages[49].content, "Msg 50");
    assert.strictEqual(page2.pagination.hasMore, false);
    assert.strictEqual(page2.pagination.nextCursor, null);

    // Combined pages contain all 100 distinct messages in strict chronological order
    const combinedIds = [...page2.messages, ...page1.messages].map((m) => m.content);
    assert.strictEqual(new Set(combinedIds).size, 100);
    assert.deepStrictEqual(
      combinedIds,
      Array.from({ length: 100 }, (_, idx) => `Msg ${idx + 1}`)
    );
  });

  test("handles identical createdAt timestamps deterministically via _id tie-breaker across cursor boundaries", async () => {
    const sharedTimestamp = new Date(Date.UTC(2026, 2, 1, 9, 0, 0));
    for (let i = 1; i <= 5; i++) {
      storedMessages.push({
        _id: objectIdHex(i),
        community: "comm-msg-1",
        channel: "general",
        sender: { _id: "user-member", name: "Participant Alice", role: "participant", avatar: "" },
        content: `Tied ${i}`,
        reactions: [],
        createdAt: sharedTimestamp,
      });
    }

    const p1 = await (
      await fetch(`${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=2`, {
        headers: authHeaders("user-member"),
      })
    ).json();
    assert.deepStrictEqual(p1.messages.map((m) => m.content), ["Tied 4", "Tied 5"]);
    assert.strictEqual(p1.pagination.hasMore, true);

    const p2 = await (
      await fetch(
        `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=2&before=${encodeURIComponent(p1.pagination.nextCursor)}`,
        { headers: authHeaders("user-member") }
      )
    ).json();
    assert.deepStrictEqual(p2.messages.map((m) => m.content), ["Tied 2", "Tied 3"]);
    assert.strictEqual(p2.pagination.hasMore, true);

    const p3 = await (
      await fetch(
        `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=2&before=${encodeURIComponent(p2.pagination.nextCursor)}`,
        { headers: authHeaders("user-member") }
      )
    ).json();
    assert.deepStrictEqual(p3.messages.map((m) => m.content), ["Tied 1"]);
    assert.strictEqual(p3.pagination.hasMore, false);
    assert.strictEqual(p3.pagination.nextCursor, null);
  });

  test("clamps oversized limit to 100 and rejects malformed limits or cursors with 400", async () => {
    for (let i = 1; i <= 120; i++) {
      storedMessages.push({
        _id: objectIdHex(i),
        community: "comm-msg-1",
        channel: "general",
        sender: { _id: "user-member", name: "Participant Alice", role: "participant", avatar: "" },
        content: `Bulk ${i}`,
        reactions: [],
        createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000),
      });
    }

    const clampedRes = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=500`,
      { headers: authHeaders("user-member") }
    );
    assert.strictEqual(clampedRes.status, 200);
    const clampedData = await clampedRes.json();
    assert.strictEqual(clampedData.pagination.limit, 100);
    assert.strictEqual(clampedData.messages.length, 100);
    assert.strictEqual(clampedData.messages[0].content, "Bulk 21");
    assert.strictEqual(clampedData.messages[99].content, "Bulk 120");
    assert.strictEqual(clampedData.pagination.hasMore, true);

    for (const badLimit of ["0", "-5", "abc", "12.5"]) {
      const res = await fetch(
        `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=${encodeURIComponent(badLimit)}`,
        { headers: authHeaders("user-member") }
      );
      assert.strictEqual(res.status, 400);
    }

    const badDateCursor = Buffer.from(
      JSON.stringify({ createdAt: "not-a-date", id: objectIdHex(1) }),
      "utf8"
    ).toString("base64url");
    const badIdCursor = Buffer.from(
      JSON.stringify({ createdAt: new Date().toISOString(), id: "not-an-objectid" }),
      "utf8"
    ).toString("base64url");
    const twelveCharStringIdCursor = Buffer.from(
      JSON.stringify({ createdAt: new Date().toISOString(), id: "abcdefghijkl" }),
      "utf8"
    ).toString("base64url");
    const nonCanonicalDateCursor = Buffer.from(
      JSON.stringify({ createdAt: "2026-01-01T00:00:00Z", id: objectIdHex(1) }),
      "utf8"
    ).toString("base64url");
    const oversizedCursor = "a".repeat(257);
    const emptyObjCursor = Buffer.from("{}", "utf8").toString("base64url");

    for (const badCursor of [
      "!!!invalid!!!",
      badDateCursor,
      badIdCursor,
      twelveCharStringIdCursor,
      nonCanonicalDateCursor,
      oversizedCursor,
      emptyObjCursor,
    ]) {
      const res = await fetch(
        `${baseUrl}/api/community/comm-msg-1/channel/general/messages?before=${encodeURIComponent(badCursor)}`,
        { headers: authHeaders("user-member") }
      );
      assert.strictEqual(res.status, 400);
    }

    // Duplicate array query parameters are rejected with 400
    const arrayLimitRes = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=10&limit=20`,
      { headers: authHeaders("user-member") }
    );
    assert.strictEqual(arrayLimitRes.status, 400);

    const arrayCursorRes = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages?before=abc&before=def`,
      { headers: authHeaders("user-member") }
    );
    assert.strictEqual(arrayCursorRes.status, 400);

    // Unauthorized caller still gets 403 even with malformed query params
    const unregRes = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages?limit=0&before=bad`,
      { headers: authHeaders("user-unreg") }
    );
    assert.strictEqual(unregRes.status, 403);
  });

  test("returns empty chronological array and clean pagination metadata for an empty channel", async () => {
    const res = await fetch(
      `${baseUrl}/api/community/comm-msg-1/channel/general/messages`,
      { headers: authHeaders("user-member") }
    );
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.success, true);
    assert.deepStrictEqual(data.messages, []);
    assert.deepStrictEqual(data.pagination, {
      limit: 50,
      hasMore: false,
      nextCursor: null,
    });
  });
});
