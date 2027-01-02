const { test, describe, mock, after } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const emailService = require("../utils/emailService");
const emailTemplates = require("../templates/emails/emailTemplates");
const { LEGACY_SUBMISSION_INDEXES, migrateSubmissionUniqueIndexes } = require("../utils/submissionIndexes");

// Keep confirmation email generation and delivery outside these route tests.
const originalConfirmation = Object.getOwnPropertyDescriptor(emailTemplates, "submissionConfirmationTemplate");
Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", {
  value: () => "<p>Submission received</p>",
  configurable: true,
});
mock.method(emailService, "sendMailHelper", async () => {});
after(() => {
  mock.restoreAll();
  if (originalConfirmation) {
    Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", originalConfirmation);
  } else {
    delete emailTemplates.submissionConfirmationTemplate;
  }
});

const submissionsRouter = require("../routes/submissions");
const createSubmission = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.post
).route.stack.at(-1).handle;

const eventId = "000000000000000000000001";
const roundOne = "000000000000000000000011";
const roundTwo = "000000000000000000000012";
const registrationId = "000000000000000000000021";

// existingRounds: round keys (round id, or null for event-level) that already have a submission.
function mockServices(t, { existingRounds = [], registration, createError } = {}) {
  t.mock.method(Event, "findById", async () => ({ _id: eventId, status: "published", title: "Multi-round Event" }));
  t.mock.method(Registration, "findOne", async () =>
    registration || { _id: registrationId, participant: "participant", registrationType: "individual" });
  t.mock.method(screeningQueue, "enqueue", () => {});
  t.mock.method(Round, "findOneAndUpdate", async () => ({ acceptedParticipantCount: 1 }));
  t.mock.method(Round, "findOne", (filter) => ({
    lean: async () =>
      [roundOne, roundTwo].includes(filter._id.$eq) && filter.event === eventId
        ? { _id: filter._id.$eq, status: "active", submissionDeadline: null, acceptedParticipantCount: 0 }
        : null,
  }));

  return {
    findExisting: t.mock.method(Submission, "findOne", async (filter) =>
      existingRounds.includes(filter.round) ? { _id: "existing", round: filter.round } : null),
    upload: t.mock.method(storageService, "upload", async () => "https://example.test/submission.pdf"),
    remove: t.mock.method(storageService, "delete", async () => {}),
    save: t.mock.method(Submission, "create", async (data) => {
      if (createError) throw createError;
      return { _id: "submission", ...data };
    }),
  };
}

async function submitWith(body = {}) {
  const req = {
    params: { eventId },
    user: { _id: "participant", name: "Participant", email: "participant@example.test" },
    body: { projectTitle: "Project", projectDescription: "Description", ...body },
    file: { originalname: "submission.pdf", size: 10 },
  };
  const result = {};
  const res = {
    status(code) {
      result.status = code;
      return this;
    },
    json(data) {
      result.data = data;
    },
  };
  await createSubmission(req, res, (error) => {
    result.error = error;
  });
  return result;
}

describe("Round-scoped submission duplicate detection (#186)", () => {
  test("a Round 1 submission does not block a Round 2 submission", async (t) => {
    const { findExisting, save } = mockServices(t, { existingRounds: [roundOne] });

    const result = await submitWith({ roundId: roundTwo });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 201);
    assert.equal(findExisting.mock.calls[0].arguments[0].round, roundTwo);
    assert.equal(save.mock.calls[0].arguments[0].round, roundTwo);
  });

  test("a second submission for the same round is rejected before uploading", async (t) => {
    const { upload, save } = mockServices(t, { existingRounds: [roundOne] });

    const result = await submitWith({ roundId: roundOne });

    assert.equal(result.error?.statusCode, 400);
    assert.match(result.error.message, /already exists for this round/);
    assert.equal(upload.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
  });

  test("submissions without a round keep the one-per-event rule", async (t) => {
    const { findExisting, upload } = mockServices(t, { existingRounds: [null] });

    const result = await submitWith({ roundId: "" });

    assert.equal(result.error?.statusCode, 400);
    assert.equal(
      result.error.message,
      "A submission already exists for this team or competitor. Please delete the existing submission to upload a new one."
    );
    assert.equal(findExisting.mock.calls[0].arguments[0].round, null);
    assert.equal(upload.mock.callCount(), 0);
  });

  test("an event-level submission does not block a round submission", async (t) => {
    const { save } = mockServices(t, { existingRounds: [null] });

    const result = await submitWith({ roundId: roundOne });

    assert.equal(result.status, 201);
    assert.equal(save.mock.calls[0].arguments[0].round, roundOne);
  });

  test("team duplicate detection is scoped to the same round", async (t) => {
    const registration = {
      _id: registrationId,
      participant: "team-leader",
      registrationType: "team",
      teamName: "Builders",
      teamMembers: [
        { name: "Leader", email: "leader@example.test" },
        { name: "Participant", email: "participant@example.test" },
      ],
    };
    const { findExisting } = mockServices(t, { existingRounds: [roundOne], registration });

    const sameRound = await submitWith({ roundId: roundOne });
    const nextRound = await submitWith({ roundId: roundTwo });

    assert.equal(sameRound.error?.statusCode, 400);
    assert.equal(nextRound.status, 201);
    const filter = findExisting.mock.calls[0].arguments[0];
    assert.equal(filter.event, eventId);
    assert.equal(filter.round, roundOne);
    assert.deepEqual(filter.$or[0], { registration: registrationId });
    assert.deepEqual(filter.$or.at(-1), {
      "teamMembers.email": { $in: ["leader@example.test", "participant@example.test"] },
    });
  });

  test("invalid rounds are rejected before the duplicate lookup", async (t) => {
    const { findExisting } = mockServices(t);

    const result = await submitWith({ roundId: "000000000000000000000099" });

    assert.equal(result.error?.statusCode, 400);
    assert.equal(result.error.message, "Invalid round for this event.");
    assert.equal(findExisting.mock.callCount(), 0);
  });

  test("a unique-index race for the same round returns a round-specific 400", async (t) => {
    const duplicateKey = Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    const { remove } = mockServices(t, { createError: duplicateKey });

    const result = await submitWith({ roundId: roundOne });

    assert.equal(result.error?.statusCode, 400);
    assert.match(result.error.message, /already exists for this round/);
    assert.equal(remove.mock.callCount(), 1);
  });

  test("round-less unique-index races keep the event-level message", async (t) => {
    const duplicateKey = Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    mockServices(t, { createError: duplicateKey });

    const result = await submitWith({});

    assert.equal(result.error?.statusCode, 400);
    assert.match(result.error.message, /already exists for this team or competitor/);
  });

  test("participant and registration unique indexes are both scoped to the round", () => {
    const uniqueIndexes = Submission.schema
      .indexes()
      .filter(([, options]) => options?.unique)
      .map(([fields, options]) => ({ fields, partial: options.partialFilterExpression }));

    assert.deepEqual(uniqueIndexes, [
      { fields: { event: 1, participant: 1, round: 1 }, partial: undefined },
      { fields: { event: 1, registration: 1, round: 1 }, partial: { registration: { $exists: true } } },
    ]);
  });
});

describe("Submission unique index migration (#186)", () => {
  function fakeModel({ indexes = [], indexesError, dropError } = {}) {
    const calls = { dropIndex: [], createIndexes: 0 };
    return {
      calls,
      collection: {
        indexes: async () => {
          if (indexesError) throw indexesError;
          return indexes;
        },
        dropIndex: async (name) => {
          calls.dropIndex.push(name);
          if (dropError) throw dropError;
        },
      },
      createIndexes: async () => {
        calls.createIndexes += 1;
      },
    };
  }

  test("drops both legacy one-per-event indexes and builds the round-scoped indexes", async () => {
    assert.deepEqual(LEGACY_SUBMISSION_INDEXES, ["event_1_participant_1", "event_1_registration_1"]);
    const model = fakeModel({
      indexes: [
        { name: "_id_" },
        { name: "event_1_participant_1", unique: true },
        { name: "event_1_registration_1", unique: true },
      ],
    });

    const result = await migrateSubmissionUniqueIndexes(model);

    assert.deepEqual(result, { droppedLegacyIndexes: LEGACY_SUBMISSION_INDEXES });
    assert.deepEqual(model.calls.dropIndex, LEGACY_SUBMISSION_INDEXES);
    assert.equal(model.calls.createIndexes, 1);
  });

  test("drops only the legacy indexes that exist", async () => {
    const model = fakeModel({ indexes: [{ name: "_id_" }, { name: "event_1_registration_1" }] });

    const result = await migrateSubmissionUniqueIndexes(model);

    assert.deepEqual(result, { droppedLegacyIndexes: ["event_1_registration_1"] });
    assert.deepEqual(model.calls.dropIndex, ["event_1_registration_1"]);
  });

  test("does nothing destructive when the legacy index is absent", async () => {
    const model = fakeModel({
      indexes: [{ name: "_id_" }, { name: "event_1_participant_1_round_1" }, { name: "event_1_registration_1_round_1" }],
    });

    const result = await migrateSubmissionUniqueIndexes(model);

    assert.deepEqual(result, { droppedLegacyIndexes: [] });
    assert.deepEqual(model.calls.dropIndex, []);
    assert.equal(model.calls.createIndexes, 1);
  });

  test("handles a missing collection and a concurrently dropped index", async () => {
    const noCollection = fakeModel({ indexesError: Object.assign(new Error("ns not found"), { code: 26 }) });
    assert.deepEqual(await migrateSubmissionUniqueIndexes(noCollection), { droppedLegacyIndexes: [] });
    assert.equal(noCollection.calls.createIndexes, 1);

    const alreadyDropped = fakeModel({
      indexes: [{ name: "event_1_participant_1" }],
      dropError: Object.assign(new Error("index not found"), { code: 27 }),
    });
    assert.deepEqual(await migrateSubmissionUniqueIndexes(alreadyDropped), { droppedLegacyIndexes: [] });
    assert.equal(alreadyDropped.calls.createIndexes, 1);
  });

  test("propagates unexpected database errors", async () => {
    const model = fakeModel({ indexesError: Object.assign(new Error("not authorized"), { code: 13 }) });

    await assert.rejects(migrateSubmissionUniqueIndexes(model), /not authorized/);
    assert.equal(model.calls.createIndexes, 0);
  });
});
