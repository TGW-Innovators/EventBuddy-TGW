const { test, mock, after } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const Track = require("../models/Track");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const emailService = require("../utils/emailService");
const emailTemplates = require("../templates/emails/emailTemplates");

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
const trackId = "000000000000000000000002";
const roundId = "000000000000000000000003";
const registrationId = "000000000000000000000004";

function mockSubmissionServices(t, { trackEvent = eventId, roundEvent = eventId, round = {} } = {}) {
  t.mock.method(Event, "findById", async () => ({ _id: eventId, status: "published", title: "Practice Event" }));
  t.mock.method(Registration, "findOne", async () => ({ _id: registrationId, participant: "participant", registrationType: "individual" }));
  t.mock.method(Submission, "findOne", async () => null);
  t.mock.method(screeningQueue, "enqueue", () => {});
  t.mock.method(Round, "findOneAndUpdate", async () => ({ acceptedParticipantCount: 1 }));

  return {
    findTrack: t.mock.method(Track, "exists", async (filter) =>
      filter._id.$eq === trackId && filter.event === trackEvent ? { _id: trackId } : null),
    findRound: t.mock.method(Round, "findOne", (filter) => ({
      lean: async () =>
        filter._id.$eq === roundId && filter.event === roundEvent
          ? { _id: roundId, status: "active", submissionDeadline: null, acceptedParticipantCount: 0, ...round }
          : null,
    })),
    upload: t.mock.method(storageService, "upload", async () => "https://example.test/submission.pdf"),
    save: t.mock.method(Submission, "create", async (data) => ({ _id: "submission", ...data })),
  };
}

async function submitWith(references) {
  const req = {
    params: { eventId },
    user: { _id: "participant", name: "Participant", email: "participant@example.test" },
    body: { projectTitle: "Project", projectDescription: "Description", ...references },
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

test("submission creation scopes both optional references to the current event", async (t) => {
  const { findTrack, findRound, save } = mockSubmissionServices(t);

  const result = await submitWith({ trackId, roundId });

  assert.equal(result.status, 201);
  assert.deepEqual(findTrack.mock.calls[0].arguments, [{ _id: { $eq: trackId }, event: eventId }]);
  assert.deepEqual(findRound.mock.calls[0].arguments, [
    { _id: { $eq: roundId }, event: eventId },
    "status submissionDeadline maxParticipants acceptedParticipantCount submissionRequirements",
  ]);
  assert.equal(save.mock.calls[0].arguments[0].track, trackId);
  assert.equal(save.mock.calls[0].arguments[0].round, roundId);
  assert.equal(save.mock.calls[0].arguments[0].registration, registrationId);
});

test("submission creation accepts omitted and empty optional references", async (t) => {
  const { findTrack, findRound, save } = mockSubmissionServices(t);

  const result = await submitWith({ roundId: "" });

  assert.equal(result.status, 201);
  assert.equal(findTrack.mock.callCount(), 0);
  assert.equal(findRound.mock.callCount(), 0);
  assert.equal(save.mock.calls[0].arguments[0].track, null);
  assert.equal(save.mock.calls[0].arguments[0].round, null);
});

test("submission creation rejects non-string references before querying either model", async (t) => {
  const { findTrack, findRound, upload, save } = mockSubmissionServices(t);

  const invalidTrack = await submitWith({ trackId: { id: trackId } });
  const invalidRound = await submitWith({ roundId: [roundId] });

  assert.equal(invalidTrack.error?.statusCode, 400);
  assert.equal(invalidTrack.error.message, "Invalid track for this event.");
  assert.equal(invalidRound.error?.statusCode, 400);
  assert.equal(invalidRound.error.message, "Invalid round for this event.");
  assert.equal(findTrack.mock.callCount(), 0);
  assert.equal(findRound.mock.callCount(), 0);
  assert.equal(upload.mock.callCount(), 0);
  assert.equal(save.mock.callCount(), 0);
});

for (const { label, references, available, model } of [
  { label: "track outside the event", references: { trackId }, available: { trackEvent: "another-event" }, model: "track" },
  { label: "round missing from the event", references: { trackId, roundId }, available: { roundEvent: null }, model: "round" },
  { label: "malformed round identifier", references: { roundId: "invalid" }, model: "round" },
]) {
  test(`submission creation rejects a ${label} before uploading or saving`, async (t) => {
    const { upload, save } = mockSubmissionServices(t, available);

    const result = await submitWith(references);

    assert.equal(result.error?.statusCode, 400);
    assert.equal(result.error.message, `Invalid ${model} for this event.`);
    assert.equal(upload.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
  });
}

test("submission creation cleans up its upload when the registration uniqueness race is lost", async (t) => {
  const { upload } = mockSubmissionServices(t);
  t.mock.method(Submission, "create", async () => {
    const error = new Error("E11000 duplicate key error collection: test.submissions index: event_1_registration_1");
    error.code = 11000;
    throw error;
  });
  const remove = t.mock.method(storageService, "delete", async () => true);
  const enqueue = t.mock.method(screeningQueue, "enqueue", () => {});
  t.mock.method(Round, "findOneAndUpdate", async () => ({ acceptedParticipantCount: 1 }));

  const result = await submitWith({});

  assert.equal(result.error?.statusCode, 400);
  assert.match(result.error.message, /already exists for this team or competitor/);
  assert.equal(upload.mock.callCount(), 1);
  assert.equal(remove.mock.callCount(), 1);
  assert.equal(remove.mock.calls[0].arguments[0], "https://example.test/submission.pdf");
  assert.equal(enqueue.mock.callCount(), 0);
});
const hourMs = 60 * 60 * 1000;

for (const { label, round } of [
  { label: "an active round before its deadline", round: { status: "active", submissionDeadline: new Date(Date.now() + hourMs) } },
  { label: "an upcoming round without a deadline", round: { status: "upcoming", submissionDeadline: null } },
]) {
  test(`submission creation accepts ${label}`, async (t) => {
    const { upload, save } = mockSubmissionServices(t, { round });

    const result = await submitWith({ roundId });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 201);
    assert.equal(upload.mock.callCount(), 1);
    assert.equal(save.mock.calls[0].arguments[0].round, roundId);
  });
}

for (const { label, round, message } of [
  {
    label: "a round whose submission deadline has passed",
    round: { status: "active", submissionDeadline: new Date(Date.now() - hourMs) },
    message: "The submission deadline for this round has passed.",
  },
  {
    label: "a completed round",
    round: { status: "completed", submissionDeadline: new Date(Date.now() + hourMs) },
    message: "This round is not accepting submissions.",
  },
  {
    label: "a cancelled round",
    round: { status: "cancelled", submissionDeadline: null },
    message: "This round is not accepting submissions.",
  },
]) {
  test(`submission creation rejects ${label} before uploading or saving`, async (t) => {
    const { upload, save } = mockSubmissionServices(t, { round });

    const result = await submitWith({ roundId });

    assert.equal(result.error?.statusCode, 400);
    assert.equal(result.error.message, message);
    assert.equal(upload.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
  });
}
