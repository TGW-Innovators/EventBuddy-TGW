const { test, describe, before, after } = require("node:test");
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
  const originalMessageCreate = Message.create;
  const originalPollFind = Poll.find;
  const originalPollFindById = Poll.findById;
  const originalPollCreate = Poll.create;
  const originalPollFindOneAndUpdate = Poll.findOneAndUpdate;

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
    Poll.findOneAndUpdate = async (filter, pipeline) => {
      const poll = mockPolls.find((item) =>
        item._id === filter._id &&
        item.isClosed === false &&
        item.options.some((option) => option.id === filter["options.id"]) &&
        (!item.expiresAt || new Date(item.expiresAt) > new Date())
      );
      if (!poll) return null;

      const expression = pipeline[0].$set.options.$map.in;
      const condition = expression.$mergeObjects[1].votes.$cond;
      const optionId = condition[0].$eq[1].$literal;
      const userId = condition[1].$concatArrays[1][0].$literal;

      poll.options.forEach((option) => {
        option.votes = option.votes.filter(
          (voter) => voter.toString() !== userId.toString()
        );
        if (option.id === optionId) option.votes.push(userId);
      });

      return poll;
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
    Message.create = originalMessageCreate;
    Poll.find = originalPollFind;
    Poll.findById = originalPollFindById;
    Poll.create = originalPollCreate;
    Poll.findOneAndUpdate = originalPollFindOneAndUpdate;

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
  })

  test("POST /polls/:pollId/vote: preserves simultaneous votes from different users", async () => {
    const vote = (userId, optionId) =>
      fetch(`${baseUrl}/api/community/polls/poll-1/vote`, {
        method: "POST",
        headers: {
          ...getAuthHeader(userId),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ optionId }),
      });

    const responses = await Promise.all([
      vote("user-registered", "opt_2"),
      vote("user-organizer", "opt_1"),
    ]);

    assert.deepStrictEqual(
      responses.map((response) => response.status),
      [200, 200]
    );

    const poll = mockPolls.find((item) => item._id === "poll-1");
    const optionOne = poll.options.find((option) => option.id === "opt_1");
    const optionTwo = poll.options.find((option) => option.id === "opt_2");

    assert.ok(optionOne.votes.includes("user-organizer"));
    assert.ok(optionTwo.votes.includes("user-registered"));
    assert.ok(!optionOne.votes.includes("user-registered"));
    assert.ok(!optionTwo.votes.includes("user-organizer"));

    for (const option of poll.options) {
      assert.strictEqual(
        option.votes.filter((id) => id === "user-registered").length +
        option.votes.filter((id) => id === "user-organizer").length,
        option.votes.filter((id) =>
          id === "user-registered" || id === "user-organizer"
        ).length
      );
    }
  })



  test("POST /polls/:pollId/vote: moving a vote removes the user's previous vote", async () => {
    const vote = (optionId) =>
      fetch(`${baseUrl}/api/community/polls/poll-1/vote`, {
        method: "POST",
        headers: {
          ...getAuthHeader("user-registered"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ optionId }),
      });

    const first = await vote("opt_1");
    assert.strictEqual(first.status, 200);

    const second = await vote("opt_2");
    assert.strictEqual(second.status, 200);

    const poll = mockPolls.find((item) => item._id === "poll-1");
    const activeVotes = poll.options.filter((option) =>
      option.votes.some((id) => id.toString() === "user-registered")
    );

    assert.strictEqual(activeVotes.length, 1);
    assert.strictEqual(activeVotes[0].id, "opt_2");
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

    // Valid payload
    const validRes = await postPoll({
      question: "  Best track?  ",
      options: ["  AI  ", "  Web  "],
      expiresAt: "2027-01-01T00:00:00Z",
    });
    assert.strictEqual(validRes.status, 201);
    const validJson = await validRes.json();
    assert.strictEqual(validJson.poll.question, "Best track?");
    assert.deepStrictEqual(
      validJson.poll.options.map((o) => o.text),
      ["AI", "Web"]
    );
  });
});
