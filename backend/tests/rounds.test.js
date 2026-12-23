process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Event = require("../models/Event");
const Round = require("../models/Round");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const screeningQueue = require("../utils/screeningQueue");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result) {
  const q = {
    select: () => q,
    populate: () => q,
    sort: () => q,
    limit: () => q,
    skip: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return q;
}

describe("Rounds Authorization & Shortlist Recalculation Tests", () => {
  let server;
  let baseUrl;

  const mockUsers = {
    "u-admin": { _id: "u-admin", role: "admin", email: "admin@eb.test", isVerified: true },
    "u-org": { _id: "u-org", role: "organizer", email: "org@eb.test", isVerified: true },
    "u-other-org": { _id: "u-other-org", role: "organizer", email: "other@eb.test", isVerified: true },
    "u-judge": { _id: "u-judge", role: "participant", email: "judge@eb.test", isVerified: true },
    "u-reg": { _id: "u-reg", role: "participant", email: "reg@eb.test", isVerified: true },
    "u-unreg": { _id: "u-unreg", role: "participant", email: "unreg@eb.test", isVerified: true },
  };

  const mockEvents = {
    "evt-public": {
      _id: "evt-public",
      title: "Public Hack",
      organizer: "u-org",
      visibility: "public",
      status: "published",
      judges: [{ user: "u-judge", email: "judge@eb.test" }],
    },
    "evt-private": {
      _id: "evt-private",
      title: "Private Hack",
      organizer: "u-org",
      visibility: "private",
      status: "published",
      judges: [{ user: "u-judge", email: "judge@eb.test" }],
    },
    "evt-draft": {
      _id: "evt-draft",
      title: "Draft Hack",
      organizer: "u-org",
      visibility: "public",
      status: "draft",
      judges: [{ user: "u-judge", email: "judge@eb.test" }],
    },
    "evt-cancelled": {
      _id: "evt-cancelled",
      title: "Cancelled Hack",
      organizer: "u-org",
      visibility: "public",
      status: "cancelled",
      judges: [{ user: "u-judge", email: "judge@eb.test" }],
    },
  };

  const mockRounds = [
    { _id: "r1", event: "evt-public", name: "Open Round", order: 1, isPublic: true },
    { _id: "r2", event: "evt-public", name: "Secret Finals", order: 2, isPublic: false },
    { _id: "r3", event: "evt-private", name: "Private Public Round", order: 1, isPublic: true },
    { _id: "r4", event: "evt-private", name: "Private Internal Round", order: 2, isPublic: false },
    { _id: "r5", event: "evt-draft", name: "Draft Round", order: 1, isPublic: true },
    { _id: "r6", event: "evt-cancelled", name: "Cancelled Visible Round", order: 1, isPublic: true },
    { _id: "r7", event: "evt-cancelled", name: "Cancelled Secret Round", order: 2, isPublic: false },
  ];

  const mockRegistrations = [
    { _id: "reg-pub", event: "evt-public", participant: "u-reg", status: "registered", teamMembers: [] },
    { _id: "reg-priv", event: "evt-private", participant: "u-reg", status: "registered", teamMembers: [] },
    { _id: "reg-canc", event: "evt-cancelled", participant: "u-reg", status: "registered", teamMembers: [] },
  ];

  let mockSubmissions = [];

  const orig = {
    UserFindById: User.findById,
    EventFindById: Event.findById,
    RoundFind: Round.find,
    RegistrationFindOne: Registration.findOne,
    SubmissionFindOne: Submission.findOne,
    SubmissionFindOneAndUpdate: Submission.findOneAndUpdate,
    SubmissionFind: Submission.find,
    SubmissionUpdateMany: Submission.updateMany,
    Enqueue: screeningQueue.enqueue,
  };

  const signToken = (id) =>
    jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });

  before(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    const safeGet = (obj, id) => {
      const k = id?.toString();
      return k && Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : null;
    };

    User.findById = (id) => makeQuery(safeGet(mockUsers, id));
    Event.findById = (id) => makeQuery(safeGet(mockEvents, id));
    Registration.findOne = (filter) => {
      const found = mockRegistrations.find((r) => {
        if (filter.event && r.event !== filter.event.toString()) return false;
        if (filter.status && r.status !== filter.status) return false;
        if (filter.$or) {
          return filter.$or.some(
            (c) => c.participant && c.participant.toString() === r.participant
          );
        }
        return true;
      });
      return makeQuery(found || null);
    };
    Round.find = (filter) => {
      const rows = mockRounds.filter((r) => {
        if (filter.event && r.event !== filter.event.toString()) return false;
        if (filter.isPublic?.$ne === false && r.isPublic === false) return false;
        return true;
      });
      return makeQuery(rows);
    };
    Submission.findOne = (filter) => {
      const found = mockSubmissions.find(
        (s) =>
          s.event === filter.event?.toString() &&
          (s.shortlistStatus === "shortlisted" ||
            s.status === "shortlisted" ||
            s.status === "winner")
      );
      return makeQuery(found || null);
    };
    Submission.find = (filter) => {
      let rows = mockSubmissions.filter((s) => !filter.event || s.event === filter.event.toString());
      if (filter.aiScore) {
        rows = rows.filter(
          (s) =>
            typeof s.aiScore === "number" &&
            Number.isFinite(s.aiScore) &&
            s.aiScore >= filter.aiScore.$gte &&
            s.aiScore <= filter.aiScore.$lte &&
            s.aiProcessedAt != null &&
            filter.status?.$in?.includes(s.status)
        );
      }
      if (filter.$or) {
        rows = rows.filter(
          (s) => s.shortlistStatus === "shortlisted" || s.status === "shortlisted" || s.status === "winner"
        );
      }
      if (filter._id?.$in) {
        const set = new Set(filter._id.$in.map(String));
        rows = rows.filter((s) => set.has(s._id));
      }
      const q = {
        populate: () => q,
        sort: () => {
          rows = [...rows].sort((a, b) => (b.aiScore ?? 0) - (a.aiScore ?? 0));
          return q;
        },
        limit: (n) => {
          rows = rows.slice(0, n);
          return q;
        },
        then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
      };
      return q;
    };
    Submission.findOneAndUpdate = async (filter, update) => {
      const found = mockSubmissions.find((s) => {
        if (filter._id && s._id !== filter._id.toString()) return false;
        if (filter.status?.$ne && s.status === filter.status.$ne) return false;
        return true;
      });
      if (!found) return null;
      Object.assign(found, update.$set || {});
      return found;
    };
    Submission.updateMany = async (filter, update) => {
      const inSet = filter._id?.$in ? new Set(filter._id.$in.map(String)) : null;
      for (const s of mockSubmissions) {
        if (filter.event && s.event !== filter.event.toString()) continue;
        if (inSet && !inSet.has(s._id)) continue;
        Object.assign(s, update.$set);
      }
      return { acknowledged: true };
    };
    screeningQueue.enqueue = async () => { };

    const app = express();
    app.use(express.json());
    app.use("/api/rounds", require("../routes/rounds"));
    app.use("/api/submissions", require("../routes/submissions"));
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
    User.findById = orig.UserFindById;
    Event.findById = orig.EventFindById;
    Round.find = orig.RoundFind;
    Registration.findOne = orig.RegistrationFindOne;
    Submission.findOne = orig.SubmissionFindOne;
    Submission.findOneAndUpdate = orig.SubmissionFindOneAndUpdate;
    Submission.find = orig.SubmissionFind;
    Submission.updateMany = orig.SubmissionUpdateMany;
    screeningQueue.enqueue = orig.Enqueue;
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("GET /api/rounds/event/:eventId returns 404 when parent event does not exist and 401 for malformed or non-Bearer token", async () => {
    const missing = await fetch(`${baseUrl}/api/rounds/event/nonexistent`);
    assert.equal(missing.status, 404);

    for (const authHeader of ["Bearer null", "Bearer undefined", "Basic abc123", "Bearer ", "Bearer not-a-jwt"]) {
      const badToken = await fetch(`${baseUrl}/api/rounds/event/evt-public`, {
        headers: { Authorization: authHeader },
      });
      assert.equal(badToken.status, 401);
    }
  });

  test("GET /api/rounds/event/:eventId filters non-public rounds on public events by role", async () => {
    const guestRes = await fetch(`${baseUrl}/api/rounds/event/evt-public`);
    assert.equal(guestRes.status, 200);
    const guestJson = await guestRes.json();
    assert.deepEqual(
      guestJson.rounds.map((r) => r._id),
      ["r1"]
    );

    const regRes = await fetch(`${baseUrl}/api/rounds/event/evt-public`, {
      headers: { Authorization: `Bearer ${signToken("u-reg")}` },
    });
    assert.equal(regRes.status, 200);
    const regJson = await regRes.json();
    assert.deepEqual(
      regJson.rounds.map((r) => r._id),
      ["r1"]
    );

    for (const staffId of ["u-judge", "u-org", "u-admin"]) {
      const staffRes = await fetch(`${baseUrl}/api/rounds/event/evt-public`, {
        headers: { Authorization: `Bearer ${signToken(staffId)}` },
      });
      assert.equal(staffRes.status, 200);
      const staffJson = await staffRes.json();
      assert.deepEqual(
        staffJson.rounds.map((r) => r._id),
        ["r1", "r2"]
      );
    }
  });

  test("GET /api/rounds/event/:eventId enforces private, draft, and cancelled event policies", async () => {
    // Private event: guest -> 401, unregistered -> 403, confirmed reg -> public rounds only, organizer -> all
    assert.equal((await fetch(`${baseUrl}/api/rounds/event/evt-private`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/rounds/event/evt-private`, {
          headers: { Authorization: `Bearer ${signToken("u-unreg")}` },
        })
      ).status,
      403
    );
    const privReg = await fetch(`${baseUrl}/api/rounds/event/evt-private`, {
      headers: { Authorization: `Bearer ${signToken("u-reg")}` },
    });
    assert.equal(privReg.status, 200);
    assert.deepEqual((await privReg.json()).rounds.map((r) => r._id), ["r3"]);

    const privOrg = await fetch(`${baseUrl}/api/rounds/event/evt-private`, {
      headers: { Authorization: `Bearer ${signToken("u-org")}` },
    });
    assert.equal(privOrg.status, 200);
    assert.deepEqual((await privOrg.json()).rounds.map((r) => r._id), ["r3", "r4"]);

    // Draft event: guest, reg, judge -> 403; owner & admin -> 200
    assert.equal((await fetch(`${baseUrl}/api/rounds/event/evt-draft`)).status, 403);
    for (const deniedId of ["u-reg", "u-judge", "u-other-org"]) {
      assert.equal(
        (
          await fetch(`${baseUrl}/api/rounds/event/evt-draft`, {
            headers: { Authorization: `Bearer ${signToken(deniedId)}` },
          })
        ).status,
        403
      );
    }
    assert.equal(
      (
        await fetch(`${baseUrl}/api/rounds/event/evt-draft`, {
          headers: { Authorization: `Bearer ${signToken("u-org")}` },
        })
      ).status,
      200
    );

    // Cancelled event: guest & unregistered -> 403; confirmed reg -> public rounds; owner -> all
    assert.equal((await fetch(`${baseUrl}/api/rounds/event/evt-cancelled`)).status, 403);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/rounds/event/evt-cancelled`, {
          headers: { Authorization: `Bearer ${signToken("u-unreg")}` },
        })
      ).status,
      403
    );
    const cancReg = await fetch(`${baseUrl}/api/rounds/event/evt-cancelled`, {
      headers: { Authorization: `Bearer ${signToken("u-reg")}` },
    });
    assert.equal(cancReg.status, 200);
    assert.deepEqual((await cancReg.json()).rounds.map((r) => r._id), ["r6"]);

    const cancOrg = await fetch(`${baseUrl}/api/rounds/event/evt-cancelled`, {
      headers: { Authorization: `Bearer ${signToken("u-org")}` },
    });
    assert.equal(cancOrg.status, 200);
    assert.deepEqual((await cancOrg.json()).rounds.map((r) => r._id), ["r6", "r7"]);
  });

  test("POST /api/submissions/event/:eventId/advance-top enforces ownership, demotes displaced finalists, and revokes socket access", async () => {
    const socketMod = require("../socket");
    const origRevoke = socketMod.revokeShortlistAccessForRecord;
    const revokedIds = [];
    socketMod.revokeShortlistAccessForRecord = async (sub) => {
      revokedIds.push(sub._id);
    };

    mockSubmissions = [
      {
        _id: "sub-old-finalist",
        event: "evt-public",
        participant: "u-reg",
        aiScore: 72,
        aiProcessedAt: new Date(),
        status: "shortlisted",
        shortlistStatus: "shortlisted",
      },
      {
        _id: "sub-new-top",
        event: "evt-public",
        participant: "u-unreg",
        aiScore: 95,
        aiProcessedAt: new Date(),
        status: "screened",
        shortlistStatus: "pending",
      },
    ];

    try {
      // Non-owner organizer rejected
      const forbiddenRes = await fetch(
        `${baseUrl}/api/submissions/event/evt-public/advance-top`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${signToken("u-other-org")}`,
          },
          body: JSON.stringify({ topN: 1 }),
        }
      );
      assert.equal(forbiddenRes.status, 403);

      // Owner recalculates top 1: sub-new-top promoted, sub-old-finalist demoted cleanly
      const okRes = await fetch(
        `${baseUrl}/api/submissions/event/evt-public/advance-top`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${signToken("u-org")}`,
          },
          body: JSON.stringify({ topN: 1 }),
        }
      );
      assert.equal(okRes.status, 200);

      const newTop = mockSubmissions.find((s) => s._id === "sub-new-top");
      const oldFinalist = mockSubmissions.find((s) => s._id === "sub-old-finalist");
      assert.equal(newTop.status, "shortlisted");
      assert.equal(newTop.shortlistStatus, "shortlisted");
      assert.equal(oldFinalist.status, "screened");
      assert.equal(oldFinalist.shortlistStatus, "pending");
      assert.deepEqual(revokedIds, ["sub-old-finalist"]);
    } finally {
      socketMod.revokeShortlistAccessForRecord = origRevoke;
    }
  });

  test("POST /api/submissions/event/:eventId/advance-top excludes pending, failed, missing, and invalid AI scores when topN exceeds eligible results", async () => {
    mockSubmissions = [
      {
        _id: "sub-scored-95",
        event: "evt-public",
        participant: "u-reg",
        aiScore: 95,
        aiProcessedAt: new Date(),
        status: "screened",
        shortlistStatus: "pending",
      },
      {
        _id: "sub-scored-80",
        event: "evt-public",
        participant: "u-unreg",
        aiScore: 80,
        aiProcessedAt: new Date(),
        status: "winner",
        shortlistStatus: "shortlisted",
      },
      {
        _id: "sub-scored-zero",
        event: "evt-public",
        participant: "u-judge",
        aiScore: 0,
        aiProcessedAt: new Date(),
        status: "under_review",
        shortlistStatus: "pending",
      },
      {
        _id: "sub-pending-missing-score",
        event: "evt-public",
        participant: "u-admin",
        status: "screening_pending",
        shortlistStatus: "pending",
      },
      {
        _id: "sub-pending-stale-score",
        event: "evt-public",
        participant: "u-org",
        aiScore: 99,
        aiProcessedAt: new Date(),
        status: "screening_pending",
        shortlistStatus: "pending",
      },
      {
        _id: "sub-failed-screening",
        event: "evt-public",
        participant: "u-other-org",
        aiScore: 100,
        aiProcessedAt: new Date(),
        status: "submitted",
        shortlistStatus: "pending",
      },
      {
        _id: "sub-no-processing-marker",
        event: "evt-public",
        participant: "u-reg",
        aiScore: 90,
        aiProcessedAt: null,
        status: "screened",
        shortlistStatus: "pending",
      },
      {
        _id: "sub-score-over-range",
        event: "evt-public",
        participant: "u-unreg",
        aiScore: 101,
        aiProcessedAt: new Date(),
        status: "screened",
        shortlistStatus: "pending",
      },
      {
        _id: "sub-score-under-range",
        event: "evt-public",
        participant: "u-judge",
        aiScore: -1,
        aiProcessedAt: new Date(),
        status: "screened",
        shortlistStatus: "pending",
      },
    ];

    const res = await fetch(
      `${baseUrl}/api/submissions/event/evt-public/advance-top`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${signToken("u-org")}`,
        },
        body: JSON.stringify({ topN: 5 }),
      }
    );

    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.count, 3);
    assert.deepEqual(
      payload.shortlisted.map((submission) => submission._id),
      ["sub-scored-95", "sub-scored-80", "sub-scored-zero"]
    );

    const byId = new Map(mockSubmissions.map((submission) => [submission._id, submission]));
    for (const id of ["sub-scored-95", "sub-scored-80", "sub-scored-zero"]) {
      assert.equal(byId.get(id).status, "shortlisted");
      assert.equal(byId.get(id).shortlistStatus, "shortlisted");
    }
    for (const id of [
      "sub-pending-missing-score",
      "sub-pending-stale-score",
      "sub-failed-screening",
      "sub-no-processing-marker",
      "sub-score-over-range",
      "sub-score-under-range",
    ]) {
      assert.notEqual(byId.get(id).status, "shortlisted");
      assert.notEqual(byId.get(id).shortlistStatus, "shortlisted");
    }
    assert.equal(byId.get("sub-pending-missing-score").status, "screening_pending");
    assert.equal(byId.get("sub-pending-stale-score").status, "screening_pending");
    assert.equal(byId.get("sub-failed-screening").status, "submitted");
  });

  test("POST /api/submissions/event/:eventId/batch-screen clears shortlist state before re-screening", async () => {
    const socketMod = require("../socket");
    const origRevoke = socketMod.revokeShortlistAccessForRecord;
    const revokedIds = [];
    socketMod.revokeShortlistAccessForRecord = async (sub) => {
      revokedIds.push(sub._id);
    };

    mockSubmissions = [
      {
        _id: "sub-batch-1",
        event: "evt-public",
        participant: "u-reg",
        status: "shortlisted",
        shortlistStatus: "shortlisted",
        save: async () => { },
      },
    ];

    try {
      const res = await fetch(
        `${baseUrl}/api/submissions/event/evt-public/batch-screen`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${signToken("u-org")}` },
        }
      );
      assert.equal(res.status, 200);
      assert.equal(mockSubmissions[0].status, "screening_pending");
      assert.equal(mockSubmissions[0].shortlistStatus, "pending");
      assert.deepEqual(revokedIds, ["sub-batch-1"]);
    } finally {
      socketMod.revokeShortlistAccessForRecord = origRevoke;
    }
  });
});

function makeEventOrderDuplicateError(eventId, order) {
  const err = new Error(
    `E11000 duplicate key error collection: EventBuddy.rounds index: event_1_order_1 dup key: { event: "${eventId}", order: ${order} }`
  );
  err.code = 11000;
  err.keyPattern = { event: 1, order: 1 };
  err.keyValue = { event: eventId, order };
  return err;
}

describe("Round Ordering, Duplicate Conflict & Simulated Concurrency Tests", () => {
  // Note: These tests run against an in-memory Round store that enforces the
  // { event: 1, order: 1 } unique constraint and simulates concurrent requests
  // (no live MongoDB server is required).
  let server;
  let baseUrl;
  let roundsStore = [];
  let nextRoundId = 1;
  let findOneHook = null;
  let createHook = null;

  const mockUsers = {
    "u-admin": { _id: "u-admin", role: "admin", email: "admin@eb.test", isVerified: true },
    "u-org": { _id: "u-org", role: "organizer", email: "org@eb.test", isVerified: true },
    "u-other-org": { _id: "u-other-org", role: "organizer", email: "other@eb.test", isVerified: true },
  };

  const mockEvents = {
    "evt-order-1": {
      _id: "evt-order-1",
      title: "Order Test Event 1",
      organizer: "u-org",
      visibility: "public",
      status: "published",
      judges: [],
    },
    "evt-order-2": {
      _id: "evt-order-2",
      title: "Order Test Event 2",
      organizer: "u-org",
      visibility: "public",
      status: "published",
      judges: [],
    },
  };

  const orig = {
    UserFindById: User.findById,
    EventFindById: Event.findById,
    RoundFind: Round.find,
    RoundFindOne: Round.findOne,
    RoundFindById: Round.findById,
    RoundCreate: Round.create,
  };

  const signToken = (id) =>
    jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });

  function makeSortableQuery(getRows, single = false) {
    let sortSpec = null;
    let selectFields = null;

    const execute = async () => {
      let rows = getRows().map((r) => ({ ...r }));
      if (sortSpec && typeof sortSpec.order === "number") {
        const dir = sortSpec.order;
        rows.sort((a, b) => (a.order - b.order) * dir);
      }
      if (selectFields === "order") {
        rows = rows.map((r) => ({ _id: r._id, order: r.order }));
      }
      return single ? (rows[0] || null) : rows;
    };

    const q = {
      select: (fields) => {
        selectFields = fields;
        return q;
      },
      sort: (spec) => {
        sortSpec = spec;
        return q;
      },
      lean: () => q,
      then: (resolve, reject) => execute().then(resolve, reject),
      catch: (reject) => execute().catch(reject),
    };
    return q;
  }

  function makeRoundDocument(record) {
    const eventId = record.event;
    const doc = {
      ...record,
      populate: async (path) => {
        if (path === "event") {
          doc.event = mockEvents[eventId] || null;
        }
        return doc;
      },
      save: async () => {
        const conflict = roundsStore.find(
          (r) => r._id !== doc._id && r.event === eventId && r.order === doc.order
        );
        if (conflict) {
          throw makeEventOrderDuplicateError(eventId, doc.order);
        }
        const idx = roundsStore.findIndex((r) => r._id === doc._id);
        if (idx !== -1) {
          roundsStore[idx] = {
            ...roundsStore[idx],
            name: doc.name,
            description: doc.description,
            roundType: doc.roundType,
            order: doc.order,
            startDate: doc.startDate,
            endDate: doc.endDate,
            status: doc.status,
            submissionDeadline: doc.submissionDeadline,
            maxParticipants: doc.maxParticipants,
            isPublic: doc.isPublic,
          };
        }
        return doc;
      },
      deleteOne: async () => {
        roundsStore = roundsStore.filter((r) => r._id !== doc._id);
        return { deletedCount: 1 };
      },
    };
    return doc;
  }

  before(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    const safeGet = (obj, id) => {
      const k = id?.toString();
      return k && Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : null;
    };

    User.findById = (id) => makeQuery(safeGet(mockUsers, id));
    Event.findById = (id) => makeQuery(safeGet(mockEvents, id));
    Round.find = (filter = {}) =>
      makeSortableQuery(() =>
        roundsStore.filter((r) => !filter.event || r.event === filter.event.toString())
      );
    Round.findOne = (filter = {}) => {
      const query = makeSortableQuery(
        () => roundsStore.filter((r) => !filter.event || r.event === filter.event.toString()),
        true
      );
      if (findOneHook) {
        const origThen = query.then;
        query.then = (resolve, reject) =>
          Promise.resolve(findOneHook()).then(() => origThen(resolve, reject), reject);
      }
      return query;
    };
    Round.findById = (id) => {
      const found = roundsStore.find((r) => r._id === id?.toString());
      const doc = found ? makeRoundDocument(found) : null;
      return {
        populate: async (path) => (doc ? doc.populate(path) : null),
        then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
      };
    };
    Round.create = async (data) => {
      if (createHook) {
        await createHook(data);
      }
      const conflict = roundsStore.find(
        (r) => r.event === data.event.toString() && r.order === data.order
      );
      if (conflict) {
        throw makeEventOrderDuplicateError(data.event.toString(), data.order);
      }
      const created = {
        _id: `round-${nextRoundId++}`,
        status: "upcoming",
        ...data,
        event: data.event.toString(),
      };
      roundsStore.push(created);
      return { ...created };
    };

    const app = express();
    app.use(express.json());
    app.use("/api/rounds", require("../routes/rounds"));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    roundsStore = [];
    nextRoundId = 1;
    findOneHook = null;
    createHook = null;
  });

  after(async () => {
    User.findById = orig.UserFindById;
    Event.findById = orig.EventFindById;
    Round.find = orig.RoundFind;
    Round.findOne = orig.RoundFindOne;
    Round.findById = orig.RoundFindById;
    Round.create = orig.RoundCreate;
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  async function postRound(eventId, body, userId = "u-org") {
    const res = await fetch(`${baseUrl}/api/rounds/event/${eventId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signToken(userId)}`,
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  async function putRound(roundId, body, userId = "u-org") {
    const res = await fetch(`${baseUrl}/api/rounds/${roundId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signToken(userId)}`,
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  test("Round schema preserves unique compound index on { event: 1, order: 1 }", () => {
    const indexes = Round.schema.indexes();
    const hasCompoundUnique = indexes.some(
      ([fields, options]) =>
        fields.event === 1 && fields.order === 1 && options?.unique === true
    );
    assert.equal(hasCompoundUnique, true);
  });

  test("assigns order 1 for the first round in an empty event and increments consecutively", async () => {
    const first = await postRound("evt-order-1", { name: "Qualifier" });
    assert.equal(first.status, 201);
    assert.equal(first.json.round.order, 1);

    const second = await postRound("evt-order-1", { name: "Semifinal" });
    assert.equal(second.status, 201);
    assert.equal(second.json.round.order, 2);

    const third = await postRound("evt-order-1", { name: "Finals" });
    assert.equal(third.status, 201);
    assert.equal(third.json.round.order, 3);

    // Independent event still starts at order 1
    const otherEvent = await postRound("evt-order-2", { name: "Event 2 Round 1" });
    assert.equal(otherEvent.status, 201);
    assert.equal(otherEvent.json.round.order, 1);
  });

  test("assigns max(order) + 1 after deleting a middle round", async () => {
    const r1 = await postRound("evt-order-1", { name: "Round 1" });
    const r2 = await postRound("evt-order-1", { name: "Round 2" });
    const r3 = await postRound("evt-order-1", { name: "Round 3" });
    assert.deepEqual(
      [r1.json.round.order, r2.json.round.order, r3.json.round.order],
      [1, 2, 3]
    );

    const delRes = await fetch(`${baseUrl}/api/rounds/${r2.json.round._id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-org")}` },
    });
    assert.equal(delRes.status, 200);

    const r4 = await postRound("evt-order-1", { name: "Round 4" });
    assert.equal(r4.status, 201);
    assert.equal(r4.json.round.order, 4);
  });

  test("handles sparse existing orders [1, 3] by assigning 4", async () => {
    roundsStore.push(
      { _id: "seed-1", event: "evt-order-1", name: "Seed 1", order: 1 },
      { _id: "seed-3", event: "evt-order-1", name: "Seed 3", order: 3 }
    );

    const created = await postRound("evt-order-1", { name: "Next Round" });
    assert.equal(created.status, 201);
    assert.equal(created.json.round.order, 4);
  });

  test("preserves explicitly supplied order values including 0 and treats blank/null as omitted", async () => {
    const zeroRound = await postRound("evt-order-1", { name: "Onboarding", order: 0 });
    assert.equal(zeroRound.status, 201);
    assert.equal(zeroRound.json.round.order, 0);

    // With only order 0 present, auto-order assigns 1
    const autoAfterZero = await postRound("evt-order-1", { name: "Round 1", order: "" });
    assert.equal(autoAfterZero.status, 201);
    assert.equal(autoAfterZero.json.round.order, 1);

    const explicitString = await postRound("evt-order-1", { name: "Wildcard", order: "5" });
    assert.equal(explicitString.status, 201);
    assert.equal(explicitString.json.round.order, 5);

    const autoAfterExplicit = await postRound("evt-order-1", { name: "Finals", order: null });
    assert.equal(autoAfterExplicit.status, 201);
    assert.equal(autoAfterExplicit.json.round.order, 6);
  });

  test("rejects invalid explicit order values with 400 Bad Request", async () => {
    for (const badOrder of ["abc", true, false, {}, []]) {
      const res = await postRound("evt-order-1", { name: "Invalid", order: badOrder });
      assert.equal(res.status, 400);
      assert.equal(res.json.success, false);
    }

    const r1 = await postRound("evt-order-1", { name: "Valid Round" });
    for (const badPutOrder of ["", null, "abc", true]) {
      const res = await putRound(r1.json.round._id, { order: badPutOrder });
      assert.equal(res.status, 400);
      assert.equal(res.json.success, false);
    }
  });

  test("returns 409 Conflict for duplicate explicit order values on POST and PUT", async () => {
    const r1 = await postRound("evt-order-1", { name: "Round 1", order: 1 });
    const r2 = await postRound("evt-order-1", { name: "Round 2", order: 2 });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);

    let createAttempts = 0;
    createHook = async () => {
      createAttempts += 1;
    };

    const dupPost = await postRound("evt-order-1", { name: "Duplicate", order: 2 });
    assert.equal(dupPost.status, 409);
    assert.equal(dupPost.json.success, false);
    assert.match(dupPost.json.message, /order 2 already exists/i);
    assert.equal(createAttempts, 1);

    // Duplicate order 0 also returns 409
    await postRound("evt-order-1", { name: "Zero Round", order: 0 });
    const dupZero = await postRound("evt-order-1", { name: "Dup Zero", order: 0 });
    assert.equal(dupZero.status, 409);

    // Updating a round to a conflicting order returns 409
    const dupPut = await putRound(r2.json.round._id, { order: 1 });
    assert.equal(dupPut.status, 409);
    assert.equal(dupPut.json.success, false);
    assert.match(dupPut.json.message, /order 1 already exists/i);

    // Updating a round while keeping its own order succeeds
    const selfPut = await putRound(r2.json.round._id, { name: "Round 2 Renamed", order: 2 });
    assert.equal(selfPut.status, 200);
    assert.equal(selfPut.json.round.name, "Round 2 Renamed");
    assert.equal(selfPut.json.round.order, 2);
  });

  test("simulated concurrency: concurrent automatic round creations retry on 11000 and receive unique sequential orders", async () => {
    // Synchronize the initial findOne reads of 4 concurrent requests so all 4
    // observe an empty event (order 1) before any Round.create completes.
    let initialReads = 0;
    let releaseBarrier;
    const barrier = new Promise((resolve) => {
      releaseBarrier = resolve;
    });

    findOneHook = async () => {
      initialReads += 1;
      if (initialReads <= 4) {
        if (initialReads === 4) {
          releaseBarrier();
        } else {
          await barrier;
        }
      }
    };

    const results = await Promise.all([
      postRound("evt-order-1", { name: "Concurrent A" }),
      postRound("evt-order-1", { name: "Concurrent B" }),
      postRound("evt-order-1", { name: "Concurrent C" }),
      postRound("evt-order-1", { name: "Concurrent D" }),
    ]);

    for (const r of results) {
      assert.equal(r.status, 201);
    }

    const assignedOrders = results.map((r) => r.json.round.order).sort((a, b) => a - b);
    assert.deepEqual(assignedOrders, [1, 2, 3, 4]);
  });

  test("duplicate-key retry recalculates max order before retrying and succeeds", async () => {
    const observedFindOneOrders = [];
    let attempt = 0;

    createHook = async (data) => {
      attempt += 1;
      observedFindOneOrders.push(data.order);
      if (attempt === 1) {
        // Another request won order 1 before our insert
        roundsStore.push({ _id: "racer-1", event: "evt-order-1", name: "Racer 1", order: 1 });
      } else if (attempt === 2) {
        // Another request won order 2 before our second insert
        roundsStore.push({ _id: "racer-2", event: "evt-order-1", name: "Racer 2", order: 2 });
      }
    };

    const res = await postRound("evt-order-1", { name: "Retried Round" });
    assert.equal(res.status, 201);
    assert.equal(res.json.round.order, 3);
    assert.deepEqual(observedFindOneOrders, [1, 2, 3]);
  });

  test("returns 409 Conflict with meaningful message when bounded retries are exhausted", async () => {
    let attempts = 0;
    createHook = async (data) => {
      attempts += 1;
      throw makeEventOrderDuplicateError(data.event.toString(), data.order);
    };

    const res = await postRound("evt-order-1", { name: "Contended Round" });
    assert.equal(res.status, 409);
    assert.equal(res.json.success, false);
    assert.equal(attempts, 5);
    assert.match(res.json.message, /unique round order/i);
  });

  test("does not retry or convert unrelated database errors into 409 Conflict", async () => {
    let nonDupAttempts = 0;
    createHook = async () => {
      nonDupAttempts += 1;
      throw new Error("Database connection lost");
    };

    const dbErrRes = await postRound("evt-order-1", { name: "DB Error Round" });
    assert.equal(dbErrRes.status, 500);
    assert.equal(nonDupAttempts, 1);

    let unrelatedDupAttempts = 0;
    createHook = async () => {
      unrelatedDupAttempts += 1;
      const err = new Error("E11000 duplicate key error index: slug_1");
      err.code = 11000;
      err.keyPattern = { slug: 1 };
      err.keyValue = { slug: "dup-slug" };
      throw err;
    };

    const unrelatedDupRes = await postRound("evt-order-1", { name: "Unrelated 11000" });
    assert.equal(unrelatedDupRes.status, 500);
    assert.equal(unrelatedDupAttempts, 1);

    let metadataLessDupAttempts = 0;
    createHook = async () => {
      metadataLessDupAttempts += 1;
      const err = new Error("E11000 duplicate key error");
      err.code = 11000;
      throw err;
    };

    const metadataLessRes = await postRound("evt-order-1", { name: "Metadata-less 11000" });
    assert.equal(metadataLessRes.status, 500);
    assert.equal(metadataLessDupAttempts, 1);
  });
});

describe("Round Date Ordering & Validation Tests", () => {
  let server;
  let baseUrl;
  let origRoundCreate;
  let origRoundCountDocuments;
  let origRoundFindById;
  let origRoundFindOne;
  let origUserFindById;
  let origEventFindById;

  const orgToken = () =>
    jwt.sign(
      { id: "u-org" },
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars",
      { expiresIn: "1h" }
    );

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    origUserFindById = User.findById;
    origEventFindById = Event.findById;
    origRoundCreate = Round.create;
    origRoundCountDocuments = Round.countDocuments;
    origRoundFindById = Round.findById;
    origRoundFindOne = Round.findOne;

    User.findById = (id) =>
      makeQuery(
        id === "u-org"
          ? { _id: "u-org", role: "organizer", email: "org@eb.test", isVerified: true }
          : null
      );
    Event.findById = (id) =>
      makeQuery(
        id === "evt-1"
          ? { _id: "evt-1", organizer: "u-org" }
          : null
      );
    Round.countDocuments = async () => 0;
    Round.findOne = () => ({
      sort() {
        return this;
      },
      select() {
        return this;
      },
      lean: async () => null,
    });
    Round.create = async (doc) => ({ _id: "r-new", ...doc });

    const app = express();
    app.use(express.json());
    app.use("/api/rounds", require("../routes/rounds"));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = origUserFindById;
    Event.findById = origEventFindById;
    Round.create = origRoundCreate;
    Round.countDocuments = origRoundCountDocuments;
    Round.findById = origRoundFindById;
    Round.findOne = origRoundFindOne;
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  test("Round model accepts valid timeline and optional dates", async () => {
    const valid = new Round({
      event: "507f1f77bcf86cd799439011",
      name: "Qualifier",
      startDate: new Date("2026-06-01T10:00:00Z"),
      endDate: new Date("2026-06-05T10:00:00Z"),
      submissionDeadline: new Date("2026-06-05T10:00:00Z"),
    });
    await valid.validate();

    const optionalOnly = new Round({
      event: "507f1f77bcf86cd799439011",
      name: "Open Round",
    });
    await optionalOnly.validate();
  });

  test("Round model rejects startDate >= endDate and submissionDeadline > endDate", async () => {
    const inverted = new Round({
      event: "507f1f77bcf86cd799439011",
      name: "Inverted",
      startDate: new Date("2026-06-10T10:00:00Z"),
      endDate: new Date("2026-06-05T10:00:00Z"),
    });
    await assert.rejects(() => inverted.validate(), { name: "ValidationError" });

    const lateDeadline = new Round({
      event: "507f1f77bcf86cd799439011",
      name: "Late Deadline",
      startDate: new Date("2026-06-01T10:00:00Z"),
      endDate: new Date("2026-06-05T10:00:00Z"),
      submissionDeadline: new Date("2026-06-06T10:00:00Z"),
    });
    await assert.rejects(() => lateDeadline.validate(), { name: "ValidationError" });
  });

  test("POST /api/rounds/event/:eventId rejects invalid date strings and bad ordering with 400", async () => {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${orgToken()}`,
    };

    const badDateRes = await fetch(`${baseUrl}/api/rounds/event/evt-1`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "R1", startDate: "not-a-date" }),
    });
    assert.equal(badDateRes.status, 400);

    const invertedRes = await fetch(`${baseUrl}/api/rounds/event/evt-1`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "R1",
        startDate: "2026-06-10T10:00:00Z",
        endDate: "2026-06-05T10:00:00Z",
      }),
    });
    assert.equal(invertedRes.status, 400);

    const lateDeadlineRes = await fetch(`${baseUrl}/api/rounds/event/evt-1`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "R1",
        startDate: "2026-06-01T10:00:00Z",
        endDate: "2026-06-05T10:00:00Z",
        submissionDeadline: "2026-06-06T10:00:00Z",
      }),
    });
    assert.equal(lateDeadlineRes.status, 400);
  });

  test("POST /api/rounds/event/:eventId accepts valid timeline and empty optional dates", async () => {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${orgToken()}`,
    };

    const res = await fetch(`${baseUrl}/api/rounds/event/evt-1`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "R1",
        startDate: "2026-06-01T10:00:00Z",
        endDate: "2026-06-05T10:00:00Z",
        submissionDeadline: "",
      }),
    });

    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.round.schedulePaused, false);
    assert.equal(data.round.submissionDeadline, null);
  });

  test("PUT /api/rounds/:roundId enforces date ordering on partial updates and allows valid updates", async () => {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${orgToken()}`,
    };

    const storedRound = {
      _id: "r-edit",
      event: { _id: "evt-1", organizer: "u-org" },
      name: "Round 1",
      startDate: new Date("2026-06-01T10:00:00Z"),
      endDate: new Date("2026-06-05T10:00:00Z"),
      submissionDeadline: new Date("2026-06-04T10:00:00Z"),
      save: async () => { },
    };
    Round.findById = () => makeQuery(storedRound);

    const invalidPause = await fetch(`${baseUrl}/api/rounds/r-edit`, {
      method: "PUT", headers, body: JSON.stringify({ schedulePaused: "false" }),
    });
    assert.equal(invalidPause.status, 400);

    const badStartRes = await fetch(`${baseUrl}/api/rounds/r-edit`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ startDate: "2026-06-07T10:00:00Z" }),
    });
    assert.equal(badStartRes.status, 400);

    const badDeadlineRes = await fetch(`${baseUrl}/api/rounds/r-edit`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ submissionDeadline: "2026-06-08T10:00:00Z" }),
    });
    assert.equal(badDeadlineRes.status, 400);

    const badStringRes = await fetch(`${baseUrl}/api/rounds/r-edit`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ endDate: "invalid-date" }),
    });
    assert.equal(badStringRes.status, 400);

    const validRes = await fetch(`${baseUrl}/api/rounds/r-edit`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        endDate: "2026-06-10T10:00:00Z",
        schedulePaused: true,
        submissionDeadline: "",
      }),
    });
    assert.equal(validRes.status, 200);
    const data = await validRes.json();
    assert.equal(data.round.schedulePaused, true);
    assert.equal(data.round.submissionDeadline, null);

    // Reject impossible calendar dates on PUT
    for (const impossibleDate of ["2026-02-30", "2026-04-31T10:00:00Z", "2025-02-29"]) {
      const badCalendarPut = await fetch(`${baseUrl}/api/rounds/r-edit`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ endDate: impossibleDate }),
      });
      assert.equal(badCalendarPut.status, 400);
    }

    // Reject impossible calendar dates on POST
    for (const impossibleDate of ["2026-02-30", "2026-04-31T10:00:00Z", "2025-02-29"]) {
      const badCalendarPost = await fetch(`${baseUrl}/api/rounds/event/evt-1`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Bad Calendar Round",
          startDate: impossibleDate,
          endDate: "2026-06-10T10:00:00Z",
        }),
      });
      assert.equal(badCalendarPost.status, 400);
    }
  });
});


describe("Round Creation Status Tests", () => {
  let server;
  let baseUrl;
  let createCalls;
  const orig = {
    UserFindById: User.findById,
    EventFindById: Event.findById,
    RoundFindOne: Round.findOne,
    RoundCreate: Round.create,
  };
  const eventId = "507f1f77bcf86cd799439011";

  const orgToken = () =>
    jwt.sign(
      { id: "u-org" },
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars",
      { expiresIn: "1h" }
    );

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    User.findById = (id) =>
      makeQuery(
        id === "u-org"
          ? { _id: "u-org", role: "organizer", email: "org@eb.test", isVerified: true }
          : null
      );
    Event.findById = (id) =>
      makeQuery(id === eventId ? { _id: eventId, organizer: "u-org" } : null);
    Round.findOne = () => ({
      sort() {
        return this;
      },
      select() {
        return this;
      },
      lean: async () => null,
    });
    // Build a real Round document so the schema default and enum apply.
    Round.create = async (doc) => {
      createCalls.push(doc);
      const round = new Round(doc);
      await round.validate();
      return round;
    };

    const app = express();
    app.use(express.json());
    app.use("/api/rounds", require("../routes/rounds"));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    createCalls = [];
  });

  after(async () => {
    User.findById = orig.UserFindById;
    Event.findById = orig.EventFindById;
    Round.findOne = orig.RoundFindOne;
    Round.create = orig.RoundCreate;
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  async function postRound(body) {
    const res = await fetch(`${baseUrl}/api/rounds/event/${eventId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgToken()}`,
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  test("POST /api/rounds/event/:eventId defaults status to upcoming when omitted", async () => {
    const res = await postRound({ name: "Qualifier" });

    assert.equal(res.status, 201);
    assert.equal(res.json.round.status, "upcoming");
    assert.equal(Object.hasOwn(createCalls[0], "status"), false);
  });

  test("POST /api/rounds/event/:eventId persists a valid selected status", async () => {
    const res = await postRound({ name: "Live Round", status: "active" });

    assert.equal(res.status, 201);
    assert.equal(res.json.round.status, "active");
    assert.equal(createCalls[0].status, "active");

    for (const status of ["upcoming", "completed", "cancelled"]) {
      const other = await postRound({ name: `Round ${status}`, status });
      assert.equal(other.status, 201);
      assert.equal(other.json.round.status, status);
    }
  });

  test("POST /api/rounds/event/:eventId rejects invalid status values with 400 before creating", async () => {
    for (const status of ["live", "ACTIVE", "", null, 1, ["active"], { $ne: "upcoming" }]) {
      const res = await postRound({ name: "Bad Status", status });
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(status)}`);
      assert.equal(res.json.success, false);
      assert.match(res.json.message, /Invalid round status/);
    }
    assert.equal(createCalls.length, 0);
  });
});

describe("Round rubrics configuration via rounds API (#281)", () => {
  let server;
  let baseUrl;
  let roundsById;
  let createCalls;
  let saveCalls;

  const orig = {
    UserFindById: User.findById,
    EventFindById: Event.findById,
    RoundFindOne: Round.findOne,
    RoundFindById: Round.findById,
    RoundCreate: Round.create,
  };

  const eventId = "507f1f77bcf86cd799439021";
  const roundId = "507f1f77bcf86cd799439022";

  const mockUsers = {
    "u-org": { _id: "u-org", role: "organizer", email: "org@eb.test", isVerified: true },
    "u-other": { _id: "u-other", role: "organizer", email: "other@eb.test", isVerified: true },
    "u-part": { _id: "u-part", role: "participant", email: "part@eb.test", isVerified: true },
  };

  const sign = (id) =>
    jwt.sign(
      { id },
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars",
      { expiresIn: "1h" }
    );

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    User.findById = (id) => makeQuery(mockUsers[id] || null);
    Event.findById = (id) =>
      makeQuery(id === eventId ? { _id: eventId, organizer: "u-org" } : null);
    Round.findOne = () => ({
      sort() {
        return this;
      },
      select() {
        return this;
      },
      lean: async () => null,
    });
    Round.create = async (doc) => {
      createCalls.push(doc);
      const round = new Round(doc);
      await round.validate();
      roundsById.set(String(round._id), round);
      return round;
    };
    Round.findById = (id) => {
      const round = roundsById.get(String(id)) || null;
      return {
        populate: async () => {
          if (!round) return null;
          const doc = {
            ...round.toObject(),
            event: { _id: eventId, organizer: "u-org" },
            save: async () => {
              saveCalls += 1;
              Object.assign(round, {
                name: doc.name,
                description: doc.description,
                roundType: doc.roundType,
                order: doc.order,
                status: doc.status,
                schedulePaused: doc.schedulePaused,
                maxParticipants: doc.maxParticipants,
                isPublic: doc.isPublic,
                startDate: doc.startDate,
                endDate: doc.endDate,
                submissionDeadline: doc.submissionDeadline,
                rubrics: doc.rubrics,
              });
              await round.validate();
              doc.rubrics = round.rubrics;
              return doc;
            },
          };
          return doc;
        },
      };
    };

    const app = express();
    app.use(express.json());
    app.use("/api/rounds", require("../routes/rounds"));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    createCalls = [];
    saveCalls = 0;
    const seeded = new Round({
      _id: roundId,
      event: eventId,
      name: "Seeded Round",
      order: 1,
      rubrics: [{ name: "Initial", description: "Init", weight: 100 }],
    });
    roundsById = new Map([[roundId, seeded]]);
  });

  after(async () => {
    User.findById = orig.UserFindById;
    Event.findById = orig.EventFindById;
    Round.findOne = orig.RoundFindOne;
    Round.findById = orig.RoundFindById;
    Round.create = orig.RoundCreate;
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  async function postRound(body, userId = "u-org") {
    const res = await fetch(`${baseUrl}/api/rounds/event/${eventId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(userId ? { Authorization: `Bearer ${sign(userId)}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  async function putRound(targetId, body, userId = "u-org") {
    const res = await fetch(`${baseUrl}/api/rounds/${targetId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...(userId ? { Authorization: `Bearer ${sign(userId)}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  test("POST /api/rounds/event/:eventId creates a round with valid normalized rubrics", async () => {
    const res = await postRound({
      name: "Finals",
      rubrics: [
        { name: " Execution ", description: " Working app ", weight: "65.5" },
        { name: "Pitch", weight: 34.5 },
      ],
    });

    assert.equal(res.status, 201);
    assert.equal(createCalls.length, 1);
    assert.deepEqual(createCalls[0].rubrics, [
      { name: "Execution", description: "Working app", weight: 65.5 },
      { name: "Pitch", description: "", weight: 34.5 },
    ]);
    assert.equal(res.json.round.rubrics.length, 2);
    assert.equal(res.json.round.rubrics[0].weight, 65.5);
  });

  test("POST /api/rounds/event/:eventId preserves requests without rubrics", async () => {
    const res = await postRound({ name: "Default Round" });

    assert.equal(res.status, 201);
    assert.equal(Object.hasOwn(createCalls[0], "rubrics"), false);
    assert.deepEqual(res.json.round.rubrics, []);
  });

  test("PUT /api/rounds/:roundId updates and clears rubrics", async () => {
    const updated = await putRound(roundId, {
      rubrics: [
        { name: "Architecture", description: "Scale", weight: 60 },
        { name: "UX", description: "Clarity", weight: 40 },
      ],
    });

    assert.equal(updated.status, 200);
    assert.equal(saveCalls, 1);
    assert.equal(updated.json.round.rubrics.length, 2);
    assert.equal(updated.json.round.rubrics[0].name, "Architecture");
    assert.equal(updated.json.round.rubrics[0].weight, 60);

    const cleared = await putRound(roundId, { rubrics: [] });
    assert.equal(cleared.status, 200);
    assert.equal(saveCalls, 2);
    assert.deepEqual(cleared.json.round.rubrics, []);
  });

  test("POST and PUT reject invalid rubrics with 400 without creating or saving", async () => {
    for (const badRubrics of [
      "not-an-array",
      null,
      [{ name: "", weight: 100 }],
      [{ name: "Missing weight" }],
      [{ name: "Negative", weight: -1 }, { name: "Rest", weight: 101 }],
      [{ name: "Bad sum", weight: 50 }],
    ]) {
      const created = await postRound({ name: "Invalid Rubric", rubrics: badRubrics });
      assert.equal(created.status, 400, `POST expected 400 for ${JSON.stringify(badRubrics)}`);
      assert.equal(created.json.success, false);

      const updated = await putRound(roundId, { rubrics: badRubrics });
      assert.equal(updated.status, 400, `PUT expected 400 for ${JSON.stringify(badRubrics)}`);
      assert.equal(updated.json.success, false);
    }

    assert.equal(createCalls.length, 0);
    assert.equal(saveCalls, 0);
    assert.equal(roundsById.get(roundId).rubrics[0].name, "Initial");
  });

  test("PUT /api/rounds/:roundId rejects unauthorized rubric updates", async () => {
    const payload = { rubrics: [{ name: "Hijack", weight: 100 }] };

    const unauth = await putRound(roundId, payload, null);
    assert.equal(unauth.status, 401);

    const participant = await putRound(roundId, payload, "u-part");
    assert.equal(participant.status, 403);

    const otherOrg = await putRound(roundId, payload, "u-other");
    assert.equal(otherOrg.status, 403);

    assert.equal(saveCalls, 0);
    assert.equal(roundsById.get(roundId).rubrics[0].name, "Initial");
  });
});
