const { afterEach, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const emailTemplates = require("../templates/emails/emailTemplates");
const { getSubmissionSeatCount, reserveRoundSeats, releaseRoundSeats } = require("../utils/roundCapacity");

const submissionsRouter = require("../routes/submissions");

const createSubmissionHandler = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.post
).route.stack.at(-1).handle;

const deleteSubmissionHandler = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/:id" && route.methods.delete
).route.stack.at(-1).handle;

const EVENT_ID = "507f1f77bcf86cd799439011";
const ROUND_ID = "507f1f77bcf86cd799439022";

function invokeCreateSubmission({ userId, email, registrationType = "solo", teamMembers = [] }) {
  const req = {
    params: { eventId: EVENT_ID },
    user: { _id: userId, email, name: "Participant" },
    body: {
      roundId: ROUND_ID,
      projectTitle: `Project ${userId}`,
      projectDescription: "Round capacity verification",
    },
    file: { originalname: "pitch.pdf", size: 128 },
  };
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return new Promise((resolve) => {
    createSubmissionHandler(req, res, (err) => resolve({ err, res, registrationType, teamMembers }))
      .then(() => resolve({ err: null, res }))
      .catch((err) => resolve({ err, res }));
  });
}

function createAtomicRoundStore(initialRound) {
  const roundState = { ...initialRound };
  const persistedSubmissions = [];

  function findOne(filter) {
    if (String(filter._id?.$eq || filter._id) !== String(roundState._id)) {
      return { lean: async () => null };
    }
    return { lean: async () => ({ ...roundState }) };
  }

  async function findOneAndUpdate(filter, update) {
    if (String(filter._id) !== String(roundState._id)) {
      return null;
    }

    if (Object.hasOwn(filter, "acceptedParticipantCount")) {
      const cond = filter.acceptedParticipantCount;
      if (cond === null && roundState.acceptedParticipantCount !== null) {
        return null;
      }
      if (cond && typeof cond === "object" && Number.isFinite(cond.$gte)) {
        if ((roundState.acceptedParticipantCount ?? -1) < cond.$gte) {
          return null;
        }
      }
    }

    if (Array.isArray(filter.$or)) {
      const unlimited =
        roundState.maxParticipants === null ||
        roundState.maxParticipants === undefined ||
        roundState.maxParticipants <= 0;
      const exprClause = filter.$or.find((c) => c.$expr)?.$expr;
      const seats = exprClause ? exprClause.$lte[0].$add[1] : 0;
      const current = roundState.acceptedParticipantCount ?? 0;
      if (!unlimited && current + seats > roundState.maxParticipants) {
        return null;
      }
    }

    if (update.$set && Object.hasOwn(update.$set, "acceptedParticipantCount")) {
      roundState.acceptedParticipantCount = update.$set.acceptedParticipantCount;
    }
    if (update.$inc && Object.hasOwn(update.$inc, "acceptedParticipantCount")) {
      roundState.acceptedParticipantCount =
        (roundState.acceptedParticipantCount ?? 0) + update.$inc.acceptedParticipantCount;
    }

    return { ...roundState };
  }

  return { roundState, persistedSubmissions, findOne, findOneAndUpdate };
}

describe("Round maxParticipants enforcement on submissions", () => {
  const cleanups = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()();
    }
  });

  function setupSubmissionMocks(t, { maxParticipants, acceptedParticipantCount = null, registrations }) {
    const store = createAtomicRoundStore({
      _id: ROUND_ID,
      event: EVENT_ID,
      status: "active",
      submissionDeadline: new Date("2099-01-01"),
      maxParticipants,
      acceptedParticipantCount,
    });

    const uploadCalls = [];
    const deleteCalls = [];

    t.mock.method(Event, "findById", async () => ({
      _id: EVENT_ID,
      title: "Hackathon",
      status: "ongoing",
      submissionDeadline: null,
    }));

    t.mock.method(Registration, "findOne", async (query) => {
      const userId = query.$or.find((c) => c.participant)?.participant;
      return registrations.find((r) => r.participant === userId) || null;
    });

    t.mock.method(Round, "findOne", store.findOne);
    t.mock.method(Round, "findOneAndUpdate", store.findOneAndUpdate);

    t.mock.method(Submission, "find", () => ({
      select: () => ({
        lean: async () => [...store.persistedSubmissions],
      }),
    }));
    t.mock.method(Submission, "findOne", async () => null);
    t.mock.method(Submission, "create", async (doc) => {
      const created = { _id: `sub-${store.persistedSubmissions.length + 1}`, ...doc };
      store.persistedSubmissions.push(created);
      return created;
    });

    t.mock.method(storageService, "upload", async (file) => {
      // Yield a tick to expose interleaving races if capacity is not reserved atomically
      await new Promise((r) => setTimeout(r, 5));
      const url = `https://cdn.example.test/${file.originalname}-${uploadCalls.length + 1}`;
      uploadCalls.push(url);
      return url;
    });
    t.mock.method(storageService, "delete", async (url) => {
      deleteCalls.push(url);
    });
    t.mock.method(screeningQueue, "enqueue", () => {});

    const origDesc = Object.getOwnPropertyDescriptor(emailTemplates, "submissionConfirmationTemplate");
    Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", {
      value: () => "<p>Confirmed</p>",
      configurable: true,
    });
    cleanups.push(() => {
      if (origDesc) {
        Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", origDesc);
      } else {
        delete emailTemplates.submissionConfirmationTemplate;
      }
    });

    return { store, uploadCalls, deleteCalls };
  }

  test("unlimited rounds (null and 0) accept submissions without rejecting or mutating round count", async (t) => {
    for (const maxParticipants of [null, 0]) {
      const reg = { _id: "reg-1", participant: "user-1", registrationType: "solo", teamMembers: [] };
      const { store, uploadCalls } = setupSubmissionMocks(t, {
        maxParticipants,
        registrations: [reg],
      });

      const result = await invokeCreateSubmission({ userId: "user-1", email: "u1@test.com" });
      assert.equal(result.err, null);
      assert.equal(result.res.statusCode, 201);
      assert.equal(uploadCalls.length, 1);
      assert.equal(store.roundState.acceptedParticipantCount, null);
    }
  });

  test("solo submissions succeed up to exact maxParticipants and reject over-cap without uploading orphan files", async (t) => {
    const registrations = [
      { _id: "reg-1", participant: "user-1", registrationType: "solo", teamMembers: [] },
      { _id: "reg-2", participant: "user-2", registrationType: "solo", teamMembers: [] },
      { _id: "reg-3", participant: "user-3", registrationType: "solo", teamMembers: [] },
    ];
    const { store, uploadCalls } = setupSubmissionMocks(t, {
      maxParticipants: 2,
      registrations,
    });

    const first = await invokeCreateSubmission({ userId: "user-1", email: "u1@test.com" });
    const second = await invokeCreateSubmission({ userId: "user-2", email: "u2@test.com" });
    const third = await invokeCreateSubmission({ userId: "user-3", email: "u3@test.com" });

    assert.equal(first.res.statusCode, 201);
    assert.equal(second.res.statusCode, 201);
    assert.equal(store.roundState.acceptedParticipantCount, 2);

    assert.equal(third.err?.statusCode, 409);
    assert.match(third.err.message, /maximum participant capacity/i);
    assert.equal(uploadCalls.length, 2);
  });

  test("team submissions consume all teamMembers seats atomically and reject teams exceeding remaining capacity", async (t) => {
    const threePersonTeam = {
      _id: "reg-team-3",
      participant: "leader-1",
      registrationType: "team",
      teamName: "Alpha",
      teamMembers: [
        { name: "L1", email: "l1@test.com" },
        { name: "M2", email: "m2@test.com" },
        { name: "M3", email: "m3@test.com" },
      ],
    };
    const twoPersonTeam = {
      _id: "reg-team-2",
      participant: "leader-2",
      registrationType: "team",
      teamName: "Beta",
      teamMembers: [
        { name: "L2", email: "l2@test.com" },
        { name: "M4", email: "m4@test.com" },
      ],
    };
    const soloFallback = {
      _id: "reg-solo",
      participant: "solo-1",
      registrationType: "solo",
      teamMembers: [],
    };

    const { store, uploadCalls } = setupSubmissionMocks(t, {
      maxParticipants: 4,
      registrations: [threePersonTeam, twoPersonTeam, soloFallback],
    });

    const first = await invokeCreateSubmission({ userId: "leader-1", email: "l1@test.com" });
    assert.equal(first.res.statusCode, 201);
    assert.equal(store.roundState.acceptedParticipantCount, 3);

    // 3 + 2 = 5 > 4 -> rejected cleanly without uploading
    const overTeam = await invokeCreateSubmission({ userId: "leader-2", email: "l2@test.com" });
    assert.equal(overTeam.err?.statusCode, 409);
    assert.equal(uploadCalls.length, 1);

    // Remaining 1 seat fits a solo registrant
    const solo = await invokeCreateSubmission({ userId: "solo-1", email: "s1@test.com" });
    assert.equal(solo.res.statusCode, 201);
    assert.equal(store.roundState.acceptedParticipantCount, 4);
    assert.equal(uploadCalls.length, 2);
  });

  test("concurrent submissions racing past maxParticipants only admit fitting callers with zero orphan files", async (t) => {
    const registrations = Array.from({ length: 6 }, (_, idx) => ({
      _id: `reg-${idx + 1}`,
      participant: `user-${idx + 1}`,
      registrationType: "solo",
      teamMembers: [],
    }));

    const { store, uploadCalls, deleteCalls } = setupSubmissionMocks(t, {
      maxParticipants: 2,
      registrations,
    });

    const results = await Promise.all(
      registrations.map((reg, idx) =>
        invokeCreateSubmission({ userId: reg.participant, email: `u${idx + 1}@test.com` })
      )
    );

    const successes = results.filter((r) => r.res.statusCode === 201);
    const rejected = results.filter((r) => r.err?.statusCode === 409);

    assert.equal(successes.length, 2);
    assert.equal(rejected.length, 4);
    assert.equal(store.roundState.acceptedParticipantCount, 2);
    assert.equal(uploadCalls.length, 2);
    assert.equal(deleteCalls.length, 0);
  });

  test("lazy initialization counts existing team submission seats and deletes release reserved seats", async (t) => {
    const preExistingSubmission = {
      _id: "sub-existing",
      round: ROUND_ID,
      teamMembers: [
        { name: "A", email: "a@test.com" },
        { name: "B", email: "b@test.com" },
      ],
    };
    const store = createAtomicRoundStore({
      _id: ROUND_ID,
      maxParticipants: 3,
      acceptedParticipantCount: null,
    });

    t.mock.method(Round, "findOne", store.findOne);
    t.mock.method(Round, "findOneAndUpdate", store.findOneAndUpdate);
    t.mock.method(Submission, "find", () => ({
      select: () => ({
        lean: async () => [preExistingSubmission],
      }),
    }));

    // 2 seats pre-exist; requesting 2 more exceeds 3 -> rejected
    const denied = await reserveRoundSeats(ROUND_ID, 2);
    assert.equal(denied, null);
    assert.equal(store.roundState.acceptedParticipantCount, 2);

    // 1 seat fits
    const allowed = await reserveRoundSeats(ROUND_ID, 1);
    assert.equal(allowed.acceptedParticipantCount, 3);

    // Delete submission frees seats back down
    assert.equal(getSubmissionSeatCount(preExistingSubmission), 2);
    t.mock.method(Submission, "findById", async () => ({
      _id: "sub-existing",
      participant: "leader-a",
      round: ROUND_ID,
      fileUrl: "https://cdn.example.test/existing.pdf",
      teamMembers: preExistingSubmission.teamMembers,
    }));
    t.mock.method(storageService, "delete", async () => {});
    t.mock.method(Submission, "findByIdAndDelete", async () => preExistingSubmission);

    const deleteRes = {
      statusCode: null,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await deleteSubmissionHandler(
      { params: { id: "sub-existing" }, user: { _id: "leader-a" } },
      deleteRes,
      (err) => { if (err) throw err; }
    );
    assert.equal(deleteRes.statusCode, 200);
    assert.equal(store.roundState.acceptedParticipantCount, 1);

    // Release remaining 1 seat
    await releaseRoundSeats(ROUND_ID, 1);
    assert.equal(store.roundState.acceptedParticipantCount, 0);
  });

  test("failed upload or submission create failure rolls back reserved round seats and cleans up uploaded file", async (t) => {
    const registrations = [
      { _id: "reg-1", participant: "user-1", registrationType: "solo", teamMembers: [] },
    ];
    const { store, deleteCalls } = setupSubmissionMocks(t, {
      maxParticipants: 1,
      registrations,
    });

    t.mock.method(Submission, "create", async () => {
      const dupErr = new Error("E11000 duplicate key");
      dupErr.code = 11000;
      throw dupErr;
    });

    const result = await invokeCreateSubmission({ userId: "user-1", email: "u1@test.com" });
    assert.equal(result.err?.statusCode, 400);
    assert.equal(store.roundState.acceptedParticipantCount, 0);
    assert.equal(deleteCalls.length, 1);
  });

  test("reserveRoundSeats rejects missing roundId and non-positive or non-integer seats", async (t) => {
    const { store } = setupSubmissionMocks(t, { maxParticipants: 5 });

    assert.equal(await reserveRoundSeats(null, 1), null);
    assert.equal(await reserveRoundSeats("", 1), null);
    assert.equal(await reserveRoundSeats(ROUND_ID, 0), null);
    assert.equal(await reserveRoundSeats(ROUND_ID, -2), null);
    assert.equal(await reserveRoundSeats(ROUND_ID, 1.5), null);
    assert.equal(await reserveRoundSeats(ROUND_ID, Number.NaN), null);
    assert.equal(await reserveRoundSeats(ROUND_ID, 0, { _id: ROUND_ID, maxParticipants: null }), null);
    assert.equal(store.roundState.acceptedParticipantCount, null);
  });
});
