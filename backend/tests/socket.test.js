const { test, describe, before, after } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const jwt = require("jsonwebtoken");
const { io: ioClient } = require("socket.io-client");

const User = require("../models/User");
const Event = require("../models/Event");
const Community = require("../models/Community");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const {
  initSocket,
  revokeRegistrationAccess,
  revokeRegistrationAccessForRecord,
  revokeShortlistAccess,
  revokeShortlistAccessForRecord,
  reconcileEventSockets,
} = require("../socket/index");

describe("Socket.IO Authorization, Handshake & Room Security Integration Tests", () => {
  const JWT_SECRET = "test-socket-secret-32-characters-long!";
  process.env.JWT_SECRET = JWT_SECRET;

  let server;
  let io;
  let port;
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
    "user-participant": {
      _id: "user-participant",
      role: "participant",
      name: "Alice Participant",
      email: "alice@eventbuddy.test",
      isVerified: true,
    },
    "user-shortlisted": {
      _id: "user-shortlisted",
      role: "participant",
      name: "Charlie Finalist",
      email: "charlie@eventbuddy.test",
      isVerified: true,
    },
    "user-unregistered": {
      _id: "user-unregistered",
      role: "participant",
      name: "Bob Unregistered",
      email: "bob@eventbuddy.test",
      isVerified: true,
    },
    "user-teammate1": {
      _id: "user-teammate1",
      role: "participant",
      name: "Dana Teammate",
      email: "dana@eventbuddy.test",
      isVerified: true,
    },
    "user-teammate2": {
      _id: "user-teammate2",
      role: "participant",
      name: "Evan Teammate",
      email: "evan@eventbuddy.test",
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

  const mockEvents = {
    "event-public": {
      _id: "event-public",
      title: "Public Hackathon 2026",
      organizer: "user-organizer",
      visibility: "public",
      status: "published",
      judges: [],
    },
    "event-ongoing": {
      _id: "event-ongoing",
      title: "Ongoing Public Expo",
      organizer: "user-organizer",
      visibility: "public",
      status: "ongoing",
      judges: [],
    },
    "event-completed": {
      _id: "event-completed",
      title: "Completed Public Showcase",
      organizer: "user-organizer",
      visibility: "public",
      status: "completed",
      judges: [],
    },
    "event-private": {
      _id: "event-private",
      title: "Private Invitational Hackathon",
      organizer: "user-organizer",
      visibility: "private",
      status: "published",
      judges: [{ user: "user-judge", email: "judge@eventbuddy.test" }],
    },
    "event-draft": {
      _id: "event-draft",
      title: "Draft Hackathon Under Construction",
      organizer: "user-organizer",
      visibility: "public",
      status: "draft",
      judges: [],
    },
    "event-cancelled": {
      _id: "event-cancelled",
      title: "Cancelled Tech Conference",
      organizer: "user-organizer",
      visibility: "public",
      status: "cancelled",
      judges: [],
    },
    "event-mutable": {
      _id: "event-mutable",
      title: "Mutable Lifecycle Event",
      organizer: "user-organizer",
      visibility: "public",
      status: "published",
      judges: [],
    },
  };

  const mockCommunities = {
    "comm-public": {
      _id: "comm-public",
      event: mockEvents["event-public"],
      name: "Public Community",
      channels: [
        { id: "general", name: "general", type: "text" },
        { id: "announcements", name: "announcements", type: "announcement" },
      ],
      members: [
        { user: "user-organizer", role: "admin" },
        { user: "user-participant", role: "member" },
        { user: "user-shortlisted", role: "member" },
      ],
      save: async function () {
        return this;
      },
    },
    "comm-private": {
      _id: "comm-private",
      event: mockEvents["event-private"],
      name: "Private Community",
      channels: [
        { id: "general", name: "general", type: "text" },
        { id: "announcements", name: "announcements", type: "announcement" },
      ],
      members: [{ user: "user-organizer", role: "admin" }],
      save: async function () {
        return this;
      },
    },
    "comm-mutable": {
      _id: "comm-mutable",
      event: mockEvents["event-mutable"],
      name: "Mutable Community",
      channels: [{ id: "general", name: "general", type: "text" }],
      members: [
        { user: "user-organizer", role: "admin" },
        { user: "user-participant", role: "member" },
      ],
      save: async function () {
        return this;
      },
    },
  };

  const mockRegistrations = [
    {
      _id: "reg-public-alice",
      event: "event-public",
      participant: "user-participant",
      teamMembers: [],
      status: "registered",
    },
    {
      _id: "reg-public-shortlisted",
      event: "event-public",
      participant: "user-shortlisted",
      teamMembers: [],
      status: "registered",
    },
    {
      _id: "reg-public-team",
      event: "event-public",
      participant: "user-teammate1",
      teamMembers: [
        { name: "Dana Teammate", email: "dana@eventbuddy.test", status: "accepted", user: "user-teammate1" },
        { name: "Evan Teammate", email: "evan@eventbuddy.test", status: "accepted", user: null },
        { name: "Unverified", email: "unverified@eventbuddy.test", status: "accepted", user: null },
      ],
      status: "registered",
    },
    {
      _id: "reg-private-alice",
      event: "event-private",
      participant: "user-participant",
      teamMembers: [],
      status: "registered",
    },
    {
      _id: "reg-cancelled-alice",
      event: "event-cancelled",
      participant: "user-participant",
      teamMembers: [],
      status: "registered",
    },
    {
      _id: "reg-mutable-alice",
      event: "event-mutable",
      participant: "user-participant",
      teamMembers: [],
      status: "registered",
    },
  ];

  const mockSubmissions = [
    {
      _id: "sub-shortlisted-charlie",
      event: "event-public",
      participant: "user-shortlisted",
      teamMembers: [],
      shortlistStatus: "shortlisted",
      status: "shortlisted",
    },
    {
      _id: "sub-shortlisted-team",
      event: "event-public",
      participant: "user-teammate1",
      teamMembers: [
        { name: "Dana Teammate", email: "dana@eventbuddy.test" },
        { name: "Evan Teammate", email: "evan@eventbuddy.test" },
      ],
      shortlistStatus: "shortlisted",
      status: "shortlisted",
    },
  ];

  // Helper to create thenable query mock
  const makeQuery = (data) => {
    const promise = Promise.resolve(data);
    promise.select = () => promise;
    promise.populate = () => promise;
    return promise;
  };

  // Original Mongoose methods for restoration
  const originalUserFindById = User.findById;
  const originalUserFind = User.find;
  const originalEventFindById = Event.findById;
  const originalCommunityFindById = Community.findById;
  const originalCommunityFindOne = Community.findOne;
  const originalRegistrationFindOne = Registration.findOne;
  const originalSubmissionFindOne = Submission.findOne;

  before(async () => {
    const safeLookup = (map, id) => {
      const key = id?.toString();
      if (!key || key === "__proto__" || key === "prototype" || key === "constructor") {
        return null;
      }
      return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
    };

    User.findById = (id) => makeQuery(safeLookup(mockUsers, id));
    User.find = (filter) => {
      const list = Object.values(mockUsers).filter((u) => {
        if (filter?.isVerified !== undefined && u.isVerified !== filter.isVerified) return false;
        if (filter?.email?.$in && !filter.email.$in.includes(u.email?.toLowerCase())) return false;
        return true;
      });
      return makeQuery(list);
    };
    Event.findById = (id) => makeQuery(safeLookup(mockEvents, id));
    Community.findById = (id) => makeQuery(safeLookup(mockCommunities, id));
    Community.findOne = (query) => {
      if (query && query.event) {
        const evId = query.event.toString();
        const match = Object.values(mockCommunities).find(
          (c) => c.event && (c.event._id === evId || c.event === evId)
        );
        return makeQuery(match || null);
      }
      return makeQuery(null);
    };
    Registration.findOne = (filter) => {
      const match = mockRegistrations.find((r) => {
        if (typeof filter._id === "string" && r._id !== filter._id) return false;
        if (filter._id?.$ne && r._id === filter._id.$ne.toString()) return false;
        if (filter.event && filter.event.toString() !== r.event.toString()) return false;
        if (filter.status && typeof filter.status === "string" && filter.status !== r.status) return false;
        if (filter.$or) {
          const userMatches = filter.$or.some((clause) => {
            if (clause.participant && clause.participant.toString() === r.participant.toString()) return true;
            if (clause.teamMembers?.$elemMatch) {
              const cond = clause.teamMembers.$elemMatch;
              return r.teamMembers.some((m) => {
                if ("status" in cond && m.status !== cond.status) return false;
                if ("user" in cond) {
                  if (cond.user === null) {
                    if (m.user !== null && m.user !== undefined) return false;
                  } else if (m.user?.toString() !== cond.user.toString()) {
                    return false;
                  }
                }
                if ("email" in cond) {
                  const memberEmail = m.email?.toLowerCase();
                  if (typeof cond.email === "string" && memberEmail !== cond.email.toLowerCase()) return false;
                  if (Array.isArray(cond.email?.$in) && !cond.email.$in.includes(memberEmail)) return false;
                }
                return true;
              });
            }
            if (clause["teamMembers.user"] && r.teamMembers.some((m) => m.user?.toString() === clause["teamMembers.user"].toString())) return true;
            if (clause["teamMembers.email"]) {
              if (typeof clause["teamMembers.email"] === "string") {
                return r.teamMembers.some((m) => m.email?.toLowerCase() === clause["teamMembers.email"].toLowerCase());
              }
              if (Array.isArray(clause["teamMembers.email"].$in)) {
                return r.teamMembers.some((m) => clause["teamMembers.email"].$in.includes(m.email?.toLowerCase()));
              }
            }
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
        if (filter._id?.$ne && s._id === filter._id.$ne.toString()) return false;
        if (filter.event && filter.event.toString() !== s.event.toString()) return false;
        if (filter.$and) {
          const participantMatch = filter.$and[0]?.$or?.some((c) => {
            if (c.participant && c.participant.toString() === s.participant.toString()) return true;
            if (c["teamMembers.email"] && Array.isArray(s.teamMembers)) {
              return s.teamMembers.some((tm) => tm.email?.toLowerCase() === c["teamMembers.email"].toLowerCase());
            }
            return false;
          });
          const statusMatch = filter.$and[1]?.$or?.some(
            (c) => c.shortlistStatus === s.shortlistStatus || (c.status && c.status.$in?.includes(s.status))
          );
          return participantMatch && statusMatch;
        }
        return true;
      });
      return makeQuery(match || null);
    };

    server = http.createServer();
    io = initSocket(server);
    await io.redisReady;

    await new Promise((resolve) => {
      server.listen(0, () => {
        port = server.address().port;
        baseUrl = `http://localhost:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = originalUserFindById;
    User.find = originalUserFind;
    Event.findById = originalEventFindById;
    Community.findById = originalCommunityFindById;
    Community.findOne = originalCommunityFindOne;
    Registration.findOne = originalRegistrationFindOne;
    Submission.findOne = originalSubmissionFindOne;

    if (io) {
      io.disconnectSockets(true);
      await new Promise((resolve) => io.close(resolve));
      if (Array.isArray(io.redisClients)) {
        await Promise.allSettled(
          io.redisClients.map((client) =>
            client.isOpen ? client.quit() : Promise.resolve()
          )
        );
      }
    }
    if (server) {
      if (server.closeAllConnections) server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const createClient = (auth = {}) => {
    return ioClient(baseUrl, {
      transports: ["websocket"],
      reconnection: false,
      auth,
    });
  };

  const generateToken = (userId, role = "participant", expiresIn = "1h") => {
    return jwt.sign({ id: userId, role }, JWT_SECRET, { expiresIn });
  };

  // =========================================================================
  // SECTION 1: Handshake Authentication & Token Handling
  // =========================================================================
  test("Handshake: permits intentional unauthenticated guest connections", (t, done) => {
    const client = createClient({});

    client.on("connect", () => {
      assert.ok(client.connected);
      client.disconnect();
      done();
    });

    client.on("connect_error", (err) => {
      done(err);
    });
  });

  test("Handshake: authenticates valid JWT token and associates user identity", (t, done) => {
    const token = generateToken("user-participant", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      assert.ok(client.connected);
      client.disconnect();
      done();
    });

    client.on("connect_error", (err) => {
      done(err);
    });
  });

  test("Handshake: REJECTS expired token and does not silently downgrade to guest", (t, done) => {
    const expiredToken = generateToken("user-participant", "participant", "-1s");
    const client = createClient({ token: expiredToken });

    client.on("connect", () => {
      client.disconnect();
      done(new Error("Expired token should have been rejected by handshake"));
    });

    client.on("connect_error", (err) => {
      assert.ok(err.message.includes("Invalid or expired token"));
      done();
    });
  });

  test("Handshake: REJECTS malformed / tampered token", (t, done) => {
    const tamperedToken = "invalid.tampered.token";
    const client = createClient({ token: tamperedToken });

    client.on("connect", () => {
      client.disconnect();
      done(new Error("Tampered token should have been rejected by handshake"));
    });

    client.on("connect_error", (err) => {
      assert.ok(err.message.includes("Invalid or expired token"));
      done();
    });
  });

  test("Handshake: REJECTS token belonging to unverified user", (t, done) => {
    const token = generateToken("user-unverified", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      client.disconnect();
      done(new Error("Unverified user should have been rejected"));
    });

    client.on("connect_error", (err) => {
      assert.ok(err.message.includes("Account is not verified"));
      done();
    });
  });

  // =========================================================================
  // SECTION 2: Event Room Joining & Status Authorization
  // =========================================================================
  test("rounds_updated reaches joined clients only for their event", (t, done) => {
    const client = createClient({});
    client.on("connect", () => {
      client.emit("join_event", "event-public", (response) => {
        assert.equal(response.success, true);
        client.once("rounds_updated", (data) => {
          assert.deepEqual(data, { eventId: "event-public" });
          client.disconnect();
          done();
        });
        io.to("event_event-private").emit("rounds_updated", { eventId: "event-private" });
        io.to("event_event-public").emit("rounds_updated", { eventId: "event-public" });
      });
    });
  });

  test("join_event: permits guest to join published public event room with audience 'all'", (t, done) => {
    const client = createClient({});

    client.on("connect", () => {
      client.emit("join_event", "event-public", (response) => {
        assert.strictEqual(response.success, true);
        assert.strictEqual(response.eventId, "event-public");
        assert.deepStrictEqual(response.audiences, ["all"]);
        client.disconnect();
        done();
      });
    });
  });

  test("join_event: permits guest to join ongoing and completed public events", (t, done) => {
    const client = createClient({});

    client.on("connect", () => {
      client.emit("join_event", "event-ongoing", (res1) => {
        assert.strictEqual(res1.success, true);
        client.emit("join_event", "event-completed", (res2) => {
          assert.strictEqual(res2.success, true);
          client.disconnect();
          done();
        });
      });
    });
  });

  test("join_event: BLOCKS guest from joining draft event room", (t, done) => {
    const client = createClient({});

    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("Draft events are not accessible"));
        client.disconnect();
        done();
      });

      client.emit("join_event", "event-draft");
    });
  });

  test("join_event: BLOCKS guest from joining cancelled event room", (t, done) => {
    const client = createClient({});

    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("Cancelled events are not accessible"));
        client.disconnect();
        done();
      });

      client.emit("join_event", "event-cancelled");
    });
  });

  test("join_event: BLOCKS guest from joining private event room", (t, done) => {
    const client = createClient({});

    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("Authentication required") || err.message.includes("Forbidden"));
        client.disconnect();
        done();
      });

      client.emit("join_event", "event-private");
    });
  });

  test("join_event: PERMITS registered participant and grants 'all' and 'registered' audience tiers", (t, done) => {
    const token = generateToken("user-participant", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      client.emit("join_event", "event-public", (response) => {
        assert.strictEqual(response.success, true);
        assert.strictEqual(response.role, "participant");
        assert.ok(response.audiences.includes("all"));
        assert.ok(response.audiences.includes("registered"));
        assert.ok(!response.audiences.includes("shortlisted"));
        client.disconnect();
        done();
      });
    });
  });

  test("join_event: PERMITS shortlisted participant and grants 'all', 'registered', and 'shortlisted' tiers", (t, done) => {
    const token = generateToken("user-shortlisted", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      client.emit("join_event", "event-public", (response) => {
        assert.strictEqual(response.success, true);
        assert.strictEqual(response.role, "participant");
        assert.ok(response.audiences.includes("shortlisted"));
        client.disconnect();
        done();
      });
    });
  });

  test("join_event: PERMITS event organizer to join draft event room", (t, done) => {
    const token = generateToken("user-organizer", "organizer");
    const client = createClient({ token });

    client.on("connect", () => {
      client.emit("join_event", "event-draft", (response) => {
        assert.strictEqual(response.success, true);
        assert.strictEqual(response.role, "organizer");
        client.disconnect();
        done();
      });
    });
  });

  // =========================================================================
  // SECTION 3: Announcement Audience Separation over Socket.IO
  // =========================================================================
  test("Announcement Socket Delivery: Public guest receives 'all' announcement", (t, done) => {
    const guestClient = createClient({});

    guestClient.on("connect", () => {
      guestClient.emit("join_event", "event-public", () => {
        guestClient.on("announcement_live", (data) => {
          assert.strictEqual(data.title, "Public Welcome");
          guestClient.disconnect();
          done();
        });

        const orgToken = generateToken("user-organizer", "organizer");
        const organizer = createClient({ token: orgToken });
        organizer.on("connect", () => {
          organizer.emit("announcement_push", {
            eventId: "event-public",
            title: "Public Welcome",
            visibleTo: "all",
          });
          setTimeout(() => organizer.disconnect(), 100);
        });
      });
    });
  });

  test("Announcement Socket Delivery: Public guest DOES NOT receive 'registered' announcement", (t, done) => {
    const guestClient = createClient({});
    let guestReceived = false;

    guestClient.on("connect", () => {
      guestClient.emit("join_event", "event-public", () => {
        guestClient.on("announcement_live", () => {
          guestReceived = true;
        });

        // Registered participant should receive it
        const regToken = generateToken("user-participant", "participant");
        const regClient = createClient({ token: regToken });

        regClient.on("connect", () => {
          regClient.emit("join_event", "event-public", () => {
            regClient.on("announcement_live", (data) => {
              assert.strictEqual(data.title, "Registered Only Announcement");
              setTimeout(() => {
                assert.strictEqual(guestReceived, false);
                guestClient.disconnect();
                regClient.disconnect();
                done();
              }, 150);
            });

            // Organizer broadcasts registered-only announcement
            const orgToken = generateToken("user-organizer", "organizer");
            const organizer = createClient({ token: orgToken });
            organizer.on("connect", () => {
              organizer.emit("announcement_push", {
                eventId: "event-public",
                title: "Registered Only Announcement",
                visibleTo: "registered",
              });
              setTimeout(() => organizer.disconnect(), 100);
            });
          });
        });
      });
    });
  });

  test("Announcement Socket Delivery: Non-shortlisted participant DOES NOT receive 'shortlisted' announcement", (t, done) => {
    const regToken = generateToken("user-participant", "participant");
    const regClient = createClient({ token: regToken });
    let regReceived = false;

    regClient.on("connect", () => {
      regClient.emit("join_event", "event-public", () => {
        regClient.on("announcement_live", () => {
          regReceived = true;
        });

        // Shortlisted client should receive it
        const shortToken = generateToken("user-shortlisted", "participant");
        const shortClient = createClient({ token: shortToken });

        shortClient.on("connect", () => {
          shortClient.emit("join_event", "event-public", () => {
            shortClient.on("announcement_live", (data) => {
              assert.strictEqual(data.title, "Shortlist Finalist Details");
              setTimeout(() => {
                assert.strictEqual(regReceived, false);
                regClient.disconnect();
                shortClient.disconnect();
                done();
              }, 150);
            });

            // Organizer broadcasts shortlisted-only announcement
            const orgToken = generateToken("user-organizer", "organizer");
            const organizer = createClient({ token: orgToken });
            organizer.on("connect", () => {
              organizer.emit("announcement_push", {
                eventId: "event-public",
                title: "Shortlist Finalist Details",
                visibleTo: "shortlisted",
              });
              setTimeout(() => organizer.disconnect(), 100);
            });
          });
        });
      });
    });
  });

  test("team direct messages acknowledge only authorized recipients and reject invalid targets", { timeout: 10000 }, async () => {
    const clients = [];
    const team = mockRegistrations.find(r => r._id === "reg-public-team");
    const originalMembers = team.teamMembers;
    const originalStatus = team.status;
    team.teamMembers = [...originalMembers,
      { user: "user-participant", status: "pending" },
      { user: "user-shortlisted", status: "declined" },
    ];
    const connect = async (id, role = "participant") => {
      const client = createClient(id ? { token: generateToken(id, role) } : {});
      clients.push(client);
      await new Promise((resolve, reject) => {
        client.once("connect", resolve);
        client.once("connect_error", reject);
      });
      await client.timeout(2000).emitWithAck("join_event", "event-public");
      return client;
    };
    try {
      const organizer = await connect("user-organizer", "organizer");
      const otherOrganizer = await connect("user-other-org", "organizer");
      const leader = await connect("user-teammate1");
      const mate = await connect("user-teammate2");
      const pending = await connect("user-participant");
      const declined = await connect("user-shortlisted");
      const guest = await connect();
      const unrelated = await connect("user-unregistered");
      const received = new Map();
      for (const client of [leader, mate, pending, declined, guest, unrelated]) {
        received.set(client, []);
        client.on("announcement_live", data => received.get(client).push(data));
      }
      const payload = { eventId: "event-public", targetTeamId: team._id, title: "Private note" };
      const send = (client, data) => client.timeout(2000).emitWithAck("announcement_push", data);
      assert.deepStrictEqual(await send(organizer, payload), { success: true });
      for (const targetTeamId of ["missing", "reg-private-alice", null, {}]) {
        assert.strictEqual((await send(organizer, { ...payload, targetTeamId })).success, false);
      }
      assert.strictEqual((await send(otherOrganizer, payload)).success, false);
      assert.strictEqual((await send(pending, payload)).success, false);
      team.status = "cancelled";
      assert.strictEqual((await send(organizer, payload)).success, false);
      await new Promise(resolve => setTimeout(resolve, 150));
      for (const client of [leader, mate]) {
        assert.strictEqual(received.get(client).length, 1);
        assert.strictEqual(received.get(client)[0].title, "Private note");
      }
      for (const client of [pending, declined, guest, unrelated]) {
        assert.strictEqual(received.get(client).length, 0);
      }
    } finally {
      team.teamMembers = originalMembers;
      team.status = originalStatus;
      for (const client of clients) client.disconnect();
    }
  });

  test("Announcement Socket Delivery: Author cannot be spoofed by client payload", (t, done) => {
    const receiverToken = generateToken("user-participant", "participant");
    const receiver = createClient({ token: receiverToken });

    receiver.on("connect", () => {
      receiver.emit("join_event", "event-public", () => {
        receiver.on("announcement_live", (data) => {
          // Verify author is bound to actual organizer identity, not spoofed
          assert.strictEqual(data.author._id, "user-organizer");
          assert.strictEqual(data.author.name, "Organizer User");
          assert.strictEqual(data.author.role, "organizer");
          assert.strictEqual(data.author.email, undefined);
          receiver.disconnect();
          done();
        });

        const orgToken = generateToken("user-organizer", "organizer");
        const organizer = createClient({ token: orgToken });
        organizer.on("connect", () => {
          organizer.emit("announcement_push", {
            eventId: "event-public",
            title: "Testing Anti-Spoofing",
            author: {
              _id: "spoofed-admin-id",
              name: "System Superuser",
              role: "admin",
              email: "admin@fake.test",
            },
            visibleTo: "all",
          });
          setTimeout(() => organizer.disconnect(), 100);
        });
      });
    });
  });

  // =========================================================================
  // SECTION 4: Secure Typing and Stop-Typing Verification
  // =========================================================================
  test("typing: BLOCKS authenticated user from emitting typing to unjoined channel", (t, done) => {
    const token = generateToken("user-participant", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("cannot emit typing indicators to a channel you have not joined"));
        client.disconnect();
        done();
      });

      // Emits typing without calling join_channel first
      client.emit("typing", {
        channelId: "comm-public_general",
      });
    });
  });

  test("typing: PERMITS joined member to emit typing and delivers to other room members", (t, done) => {
    const receiverToken = generateToken("user-shortlisted", "participant");
    const receiver = createClient({ token: receiverToken });

    receiver.on("connect", () => {
      receiver.emit("join_channel", { communityId: "comm-public", channelId: "general" }, () => {
        const senderToken = generateToken("user-participant", "participant");
        const sender = createClient({ token: senderToken });

        receiver.on("user_typing", (data) => {
          assert.strictEqual(data.channelId, "comm-public_general");
          assert.strictEqual(data.user._id, "user-participant");
          assert.strictEqual(data.user.name, "Alice Participant");
          sender.disconnect();
          receiver.disconnect();
          done();
        });

        sender.on("connect", () => {
          sender.emit("join_channel", { communityId: "comm-public", channelId: "general" }, () => {
            sender.emit("typing", {
              channelId: "comm-public_general",
              user: { _id: "spoofed-id", name: "Spoofed Name" },
            });
          });
        });
      });
    });
  });

  test("typing: safely ignores malformed typing payloads", (t, done) => {
    const token = generateToken("user-participant", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      client.emit("join_channel", { communityId: "comm-public", channelId: "general" }, () => {
        // Send invalid types
        client.emit("typing", null);
        client.emit("typing", 12345);
        client.emit("typing", { channelId: null });
        client.emit("typing", { channelId: "" });
        client.emit("stop_typing", null);
        client.emit("stop_typing", { channelId: 999 });

        setTimeout(() => {
          // If server didn't crash or error, test passes
          assert.ok(client.connected);
          client.disconnect();
          done();
        }, 100);
      });
    });
  });

  test("typing: leaving channel removes typing authorization", (t, done) => {
    const token = generateToken("user-participant", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      client.emit("join_channel", { communityId: "comm-public", channelId: "general" }, () => {
        // Leave the channel
        client.emit("leave_channel", { communityId: "comm-public", channelId: "general" });

        client.on("socket_error", (err) => {
          assert.ok(err.message.includes("cannot emit typing indicators"));
          client.disconnect();
          done();
        });

        // Now attempt to type
        setTimeout(() => {
          client.emit("typing", { channelId: "comm-public_general" });
        }, 50);
      });
    });
  });

  // =========================================================================
  // SECTION 5: Privileged Operations & Cross-Tenant Security
  // =========================================================================
  test("timer_control: BLOCKS regular participant from controlling event timer", (t, done) => {
    const token = generateToken("user-participant", "participant");
    const client = createClient({ token });

    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("Unauthorized"));
        client.disconnect();
        done();
      });

      client.emit("timer_control", { eventId: "event-public", action: "start" });
    });
  });

  test("timer_control: BLOCKS non-owner organizer from controlling another organizer's timer", (t, done) => {
    const token = generateToken("user-other-org", "organizer");
    const client = createClient({ token });

    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("Forbidden") || err.message.includes("not authorized"));
        client.disconnect();
        done();
      });

      client.emit("timer_control", { eventId: "event-public", action: "start" });
    });
  });

  test("timer snapshots survive late join, concurrent controls and reconnect", { timeout: 8000 }, async t => {
    const Round = require("../models/Round");
    const { once } = require("node:events");
    const ids = { eventId: "event-public", roundId: "r1" };
    let stored = {
      _id: ids.roundId, event: ids.eventId, status: "active", isPublic: true,
      submissionDeadline: new Date(Date.now() + 3600000),
    };
    t.mock.method(Round, "findOne", async filter => {
      if (filter.event !== stored.event || filter._id !== stored._id ||
          filter.status !== stored.status || (filter.isPublic && !stored.isPublic)) return null;
      return stored;
    });
    t.mock.method(Round, "findOneAndUpdate", async (filter, update) => {
      const expected = filter.$or ? 0 : filter["timer.revision"];
      if (expected !== (stored.timer?.revision ?? 0)) return null;
      stored = { ...stored, timer: update.$set.timer };
      return stored;
    });

    async function join(client) {
      const response = await client.timeout(1500).emitWithAck("join_event", ids.eventId);
      assert.equal(response.success, true);
      const sync = once(client, "timer_sync");
      client.emit("timer_subscribe", ids);
      return (await sync)[0];
    }
    async function send(client, action, revision, extraMinutes) {
      const sync = once(client, "timer_sync");
      client.emit("timer_control", { ...ids, revision, action, extraMinutes });
      return (await sync)[0];
    }
    const owner = createClient({ token: generateToken("user-organizer", "organizer") });
    const second = createClient({ token: generateToken("user-organizer", "organizer") });
    const guest = createClient();
    t.after(() => [owner, second, guest].forEach(client => client.disconnect()));
    assert.equal((await join(owner)).revision, 0);
    const paused = await send(owner, "pause", 0);
    assert.ok(paused.pausedAt);
    assert.deepEqual(await join(guest), paused);
    const live = once(guest, "timer_sync");
    await Promise.all([send(owner, "extend", 1, 15), send(second, "extend", 1, 15)]);
    const [extended] = await live;
    assert.equal(extended.offsetMs, 900000);
    assert.equal(stored.timer.revision, 2);
    assert.deepEqual(await send(owner, "extend", 1, 15), extended);

    guest.disconnect();
    const resumed = await send(owner, "resume", 2);
    assert.equal(resumed.pausedAt, null);
    assert.ok(resumed.offsetMs >= 900000);
    guest.connect();
    assert.deepEqual(await join(guest), resumed);
    const reset = await send(owner, "reset", 3);
    assert.equal(reset.offsetMs, 0);
    assert.equal(reset.revision, 4);

    const error = once(owner, "socket_error");
    owner.emit("timer_control", { ...ids, revision: 4, action: "extend", extraMinutes: -1 });
    assert.match((await error)[0].message, /Invalid/);
    assert.equal(stored.timer.revision, 4);

    stored.isPublic = false;
    const refresh = once(guest, "timer_refresh");
    const leaked = t.mock.fn();
    guest.on("timer_sync", leaked);
    guest.emit("timer_subscribe", ids);
    await send(owner, "pause", 4);
    assert.deepEqual((await refresh)[0], { eventId: ids.eventId });
    assert.equal(leaked.mock.callCount(), 0);
    stored.isPublic = true;
    stored.endDate = new Date(Date.now() + 3600000);
    stored.submissionDeadline = null;
    assert.equal((await join(owner)).deadline, null);
    const untimed = once(owner, "socket_error");
    owner.emit("timer_control", { ...ids, revision: 5, action: "pause" });
    assert.match((await untimed)[0].message, /No active timed round/);
  });
  // =========================================================================
  // SECTION 6: Phase 1.2 Revocation & Audience Validation Integration Tests
  // =========================================================================
  test("announcement_push: REJECTS unsupported visibleTo values with socket_error", (t, done) => {
    const orgToken = generateToken("user-organizer", "organizer");
    const client = createClient({ token: orgToken });

    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("Invalid audience"));
        client.disconnect();
        done();
      });

      client.emit("announcement_push", {
        eventId: "event-public",
        title: "Invalid Audience Socket Push",
        visibleTo: "nonexistent_audience",
      });
    });
  });

  test("revokeRegistrationAccess: revokes socket rooms and emits access_revoked", (t, done) => {
    const partToken = generateToken("user-participant", "participant");
    const client = createClient({ token: partToken });

    client.on("connect", () => {
      client.emit("join_event", "event-public", () => {
        // Now listen for access_revoked
        client.on("access_revoked", (payload) => {
          assert.strictEqual(payload.eventId, "event-public");
          assert.strictEqual(payload.reason, "registration_revoked");

          // Verify that client does NOT receive registered announcements after revocation
          let receivedUnintended = false;
          client.on("announcement_live", () => {
            receivedUnintended = true;
          });

          // Organizer broadcasts registered announcement
          const orgToken = generateToken("user-organizer", "organizer");
          const organizer = createClient({ token: orgToken });
          organizer.on("connect", () => {
            organizer.emit("announcement_push", {
              eventId: "event-public",
              title: "Registered Only Announcement",
              body: "Should not reach revoked client",
              visibleTo: "registered",
            });

            setTimeout(() => {
              assert.strictEqual(receivedUnintended, false);
              organizer.disconnect();
              client.disconnect();
              done();
            }, 150);
          });
        });

        // Trigger revocation
        setTimeout(() => {
          revokeRegistrationAccess("event-public", "user-participant");
        }, 50);
      });
    });
  });

  test("revokeShortlistAccess: revokes shortlisted room and emits access_revoked", (t, done) => {
    const shortToken = generateToken("user-shortlisted", "participant");
    const client = createClient({ token: shortToken });

    client.on("connect", () => {
      client.emit("join_event", "event-public", () => {
        client.on("access_revoked", (payload) => {
          assert.strictEqual(payload.eventId, "event-public");
          assert.strictEqual(payload.reason, "shortlist_revoked");

          let receivedUnintended = false;
          client.on("announcement_live", () => {
            receivedUnintended = true;
          });

          const orgToken = generateToken("user-organizer", "organizer");
          const organizer = createClient({ token: orgToken });
          organizer.on("connect", () => {
            organizer.emit("announcement_push", {
              eventId: "event-public",
              title: "Finalist Only Announcement",
              body: "Should not reach revoked finalist",
              visibleTo: "shortlisted",
            });

            setTimeout(() => {
              assert.strictEqual(receivedUnintended, false);
              organizer.disconnect();
              client.disconnect();
              done();
            }, 150);
          });
        });

        setTimeout(() => {
          revokeShortlistAccess("event-public", "user-shortlisted");
        }, 50);
      });
    });
  });

  // =========================================================================
  // SECTION 7: Phase A Team Revocation, Event Lifecycle Reconciliation & Typing
  // =========================================================================
  test("A2 (Team Registration Revocation): revokes all account-linked team members while preserving public viewing & unaffected users", (t, done) => {
    const teamReg = mockRegistrations.find((r) => r._id === "reg-public-team");
    const cLeader = createClient({ token: generateToken("user-teammate1", "participant") });

    cLeader.on("connect", () => {
      cLeader.emit("join_event", "event-public", () => {
        cLeader.emit("join_channel", { communityId: "comm-public", channelId: "general" }, () => {
          const cMate = createClient({ token: generateToken("user-teammate2", "participant") });

          cMate.on("connect", () => {
            cMate.emit("join_event", "event-public", () => {
              cMate.emit("join_channel", { communityId: "comm-public", channelId: "general" }, () => {
                const cUnaffected = createClient({ token: generateToken("user-participant", "participant") });

                cUnaffected.on("connect", () => {
                  cUnaffected.emit("join_event", "event-public", () => {
                    let leaderRevoked = false;
                    let mateRevoked = false;
                    let unaffectedRevoked = false;

                    cLeader.on("access_revoked", (p) => {
                      if (p.reason === "registration_revoked") leaderRevoked = true;
                    });
                    cMate.on("access_revoked", (p) => {
                      if (p.reason === "registration_revoked") mateRevoked = true;
                    });
                    cUnaffected.on("access_revoked", () => {
                      unaffectedRevoked = true;
                    });

                    // Simulate registration cancellation & revoke record
                    teamReg.status = "cancelled";
                    revokeRegistrationAccessForRecord(teamReg).then(() => {
                      let leaderReceivedReg = false;
                      let leaderReceivedPublic = false;
                      let mateReceivedReg = false;
                      let unaffectedReceivedReg = false;

                      cLeader.on("announcement_live", (d) => {
                        if (d.visibleTo === "registered") leaderReceivedReg = true;
                        if (d.visibleTo === "all") leaderReceivedPublic = true;
                      });
                      cMate.on("announcement_live", (d) => {
                        if (d.visibleTo === "registered") mateReceivedReg = true;
                      });
                      cUnaffected.on("announcement_live", (d) => {
                        if (d.visibleTo === "registered") unaffectedReceivedReg = true;
                      });

                      const org = createClient({ token: generateToken("user-organizer", "organizer") });
                      org.on("connect", () => {
                        org.emit("announcement_push", {
                          eventId: "event-public",
                          title: "Registered Broadcast",
                          visibleTo: "registered",
                        });
                        org.emit("announcement_push", {
                          eventId: "event-public",
                          title: "Public Broadcast",
                          visibleTo: "all",
                        });

                        setTimeout(() => {
                          teamReg.status = "registered";
                          assert.strictEqual(leaderRevoked, true);
                          assert.strictEqual(mateRevoked, true);
                          assert.strictEqual(unaffectedRevoked, false);
                          assert.strictEqual(leaderReceivedReg, false);
                          assert.strictEqual(mateReceivedReg, false);
                          // Public viewing MUST be preserved on public event
                          assert.strictEqual(leaderReceivedPublic, true);
                          // Unaffected registered user still receives registered broadcasts
                          assert.strictEqual(unaffectedReceivedReg, true);

                          org.disconnect();
                          cUnaffected.disconnect();
                          cMate.disconnect();
                          cLeader.disconnect();
                          done();
                        }, 180);
                      });
                    });
                  });
                });
              });
            });
          });
        });
      });
    });
  });

  test("A2 (Team Shortlist Revocation): revokes shortlisted room for all team members while preserving registered & unaffected finalists", (t, done) => {
    const teamSub = mockSubmissions.find((s) => s._id === "sub-shortlisted-team");
    const cLeader = createClient({ token: generateToken("user-teammate1", "participant") });

    cLeader.on("connect", () => {
      cLeader.emit("join_event", "event-public", (r1) => {
        assert.ok(r1.audiences.includes("shortlisted"));
        const cMate = createClient({ token: generateToken("user-teammate2", "participant") });

        cMate.on("connect", () => {
          cMate.emit("join_event", "event-public", (r2) => {
            assert.ok(r2.audiences.includes("shortlisted"));
            const cOtherFinalist = createClient({ token: generateToken("user-shortlisted", "participant") });

            cOtherFinalist.on("connect", () => {
              cOtherFinalist.emit("join_event", "event-public", () => {
                teamSub.status = "under_review";
                teamSub.shortlistStatus = "pending";

                revokeShortlistAccessForRecord(teamSub).then(() => {
                  let leaderShort = false;
                  let leaderReg = false;
                  let mateShort = false;
                  let otherShort = false;

                  cLeader.on("announcement_live", (d) => {
                    if (d.visibleTo === "shortlisted") leaderShort = true;
                    if (d.visibleTo === "registered") leaderReg = true;
                  });
                  cMate.on("announcement_live", (d) => {
                    if (d.visibleTo === "shortlisted") mateShort = true;
                  });
                  cOtherFinalist.on("announcement_live", (d) => {
                    if (d.visibleTo === "shortlisted") otherShort = true;
                  });

                  const org = createClient({ token: generateToken("user-organizer", "organizer") });
                  org.on("connect", () => {
                    org.emit("announcement_push", {
                      eventId: "event-public",
                      title: "Finalist Briefing",
                      visibleTo: "shortlisted",
                    });
                    org.emit("announcement_push", {
                      eventId: "event-public",
                      title: "Registered Update",
                      visibleTo: "registered",
                    });

                    setTimeout(() => {
                      teamSub.status = "shortlisted";
                      teamSub.shortlistStatus = "shortlisted";

                      assert.strictEqual(leaderShort, false);
                      assert.strictEqual(mateShort, false);
                      assert.strictEqual(leaderReg, true);
                      assert.strictEqual(otherShort, true);

                      org.disconnect();
                      cOtherFinalist.disconnect();
                      cMate.disconnect();
                      cLeader.disconnect();
                      done();
                    }, 180);
                  });
                });
              });
            });
          });
        });
      });
    });
  });

  test("A3 (Cancelled Event Policy): BLOCKS authenticated unregistered user from joining cancelled event room", (t, done) => {
    const client = createClient({ token: generateToken("user-unregistered", "participant") });
    client.on("connect", () => {
      client.on("socket_error", (err) => {
        assert.ok(err.message.includes("Cancelled events are only accessible"));
        client.disconnect();
        done();
      });
      client.emit("join_event", "event-cancelled");
    });
  });

  test("A3 (Live Reconciliation): event status change to draft revokes active guest & participant rooms while keeping organizer", (t, done) => {
    const guest = createClient({});

    guest.on("connect", () => {
      guest.emit("join_event", "event-mutable", () => {
        const org = createClient({ token: generateToken("user-organizer", "organizer") });
        org.on("connect", () => {
          org.emit("join_event", "event-mutable", () => {
            let guestRevoked = false;
            let orgRevoked = false;
            guest.on("access_revoked", () => {
              guestRevoked = true;
            });
            org.on("access_revoked", () => {
              orgRevoked = true;
            });

            // Transition mutable event to draft
            mockEvents["event-mutable"].status = "draft";
            reconcileEventSockets("event-mutable").then(() => {
              setTimeout(() => {
                mockEvents["event-mutable"].status = "published";
                assert.strictEqual(guestRevoked, true);
                assert.strictEqual(orgRevoked, false);
                org.disconnect();
                guest.disconnect();
                done();
              }, 80);
            });
          });
        });
      });
    });
  });

  test("A4 (Typing Live Re-Verification): revokes typing permission when registration becomes cancelled mid-session", (t, done) => {
    const reg = mockRegistrations.find((r) => r._id === "reg-mutable-alice");
    const client = createClient({ token: generateToken("user-participant", "participant") });

    client.on("connect", () => {
      client.emit("join_channel", { communityId: "comm-mutable", channelId: "general" }, () => {
        // Registration cancelled in DB without emitting leave_channel
        reg.status = "cancelled";

        client.on("socket_error", (err) => {
          reg.status = "registered";
          assert.ok(err.message.includes("Forbidden") || err.message.includes("revoked"));
          client.disconnect();
          done();
        });

        client.emit("typing", { channelId: "comm-mutable_general" });
      });
    });
  });

  test("Registration revocation preserves teammate access if user retains another active confirmed registration", (t, done) => {
    const teamReg = mockRegistrations.find((r) => r._id === "reg-public-team");
    const extraSoloReg = {
      _id: "reg-public-teammate2-solo",
      event: "event-public",
      participant: "user-teammate2",
      registrationType: "solo",
      teamMembers: [],
      status: "registered",
    };
    mockRegistrations.push(extraSoloReg);

    const cLeader = createClient({ token: generateToken("user-teammate1", "participant") });
    cLeader.on("connect", () => {
      cLeader.emit("join_event", "event-public", () => {
        const cMateWithOtherReg = createClient({ token: generateToken("user-teammate2", "participant") });
        cMateWithOtherReg.on("connect", () => {
          cMateWithOtherReg.emit("join_event", "event-public", () => {
            let leaderRevoked = false;
            let mateRevoked = false;

            cLeader.on("access_revoked", (p) => {
              if (p.reason === "registration_revoked") leaderRevoked = true;
            });
            cMateWithOtherReg.on("access_revoked", () => {
              mateRevoked = true;
            });

            teamReg.status = "cancelled";
            revokeRegistrationAccessForRecord(teamReg).then(() => {
              setTimeout(() => {
                teamReg.status = "registered";
                const idx = mockRegistrations.indexOf(extraSoloReg);
                if (idx !== -1) mockRegistrations.splice(idx, 1);

                assert.strictEqual(leaderRevoked, true);
                assert.strictEqual(mateRevoked, false);

                cMateWithOtherReg.disconnect();
                cLeader.disconnect();
                done();
              }, 80);
            });
          });
        });
      });
    });
  });

  test("Pending and declined team members do not receive registered event room access", { timeout: 10000 }, async () => {
    const teamReg = mockRegistrations.find((r) => r._id === "reg-public-team");
    const originalMembers = teamReg.teamMembers;
    const privReg = {
      _id: "reg-private-team-status",
      event: "event-private",
      participant: "user-teammate1",
      teamMembers: [
        { name: "Bob Unregistered", email: "bob@eventbuddy.test", status: "pending", user: "user-unregistered" },
        { name: "Charlie Finalist", email: "charlie@eventbuddy.test", status: "declined", user: "user-shortlisted" },
        { name: "Evan Teammate", email: "evan@eventbuddy.test", status: "accepted", user: null },
      ],
      status: "registered",
    };
    mockRegistrations.push(privReg);

    const clients = [];
    const joinPrivate = async (userId) => {
      const client = createClient({ token: generateToken(userId, "participant") });
      clients.push(client);
      await new Promise((resolve, reject) => {
        client.once("connect", resolve);
        client.once("connect_error", reject);
      });
      return client.timeout(2000).emitWithAck("join_event", "event-private");
    };

    try {
      const pendingRes = await joinPrivate("user-unregistered");
      assert.notStrictEqual(pendingRes.success, true, "Pending team member must be denied private event room");
      assert.ok(pendingRes.error, "Pending team member should receive an error response");

      const declinedRes = await joinPrivate("user-shortlisted");
      assert.notStrictEqual(declinedRes.success, true, "Declined team member must be denied private event room");
      assert.ok(declinedRes.error, "Declined team member should receive an error response");

      const acceptedRes = await joinPrivate("user-teammate2");
      assert.strictEqual(acceptedRes.success, true, "Accepted legacy email team member must be allowed");
    } finally {
      teamReg.teamMembers = originalMembers;
      const idx = mockRegistrations.indexOf(privReg);
      if (idx !== -1) mockRegistrations.splice(idx, 1);
      for (const client of clients) client.disconnect();
    }
  });
});
