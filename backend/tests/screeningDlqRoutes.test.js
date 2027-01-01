process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Submission = require("../models/Submission");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const screeningQueue = require("../utils/screeningQueue");
const storageService = require("../utils/storageService");
const emailService = require("../utils/emailService");
const emailTemplates = require("../templates/emails/emailTemplates");

const originalSendMailHelper = emailService.sendMailHelper;
const originalConfirmationTemplate = Object.getOwnPropertyDescriptor(
  emailTemplates,
  "submissionConfirmationTemplate"
);
emailService.sendMailHelper = async () => {};
Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", {
  value: () => "<p>Submission received</p>",
  configurable: true,
});

const submissionsRouter = require("../routes/submissions");

function getRouteHandler(method, path) {
  const layer = submissionsRouter.stack.find(
    ({ route }) =>
      route?.path === path && Boolean(route.methods && route.methods[method])
  );
  assert.ok(
    layer,
    `Expected route ${method.toUpperCase()} ${path} to be registered`
  );
  return layer.route.stack.at(-1).handle;
}

const listDlqHandler = getRouteHandler("get", "/event/:eventId/screening-dlq");
const replayDlqHandler = getRouteHandler(
  "post",
  "/:id/screening-dlq/replay"
);
const createSubmissionHandler = getRouteHandler("post", "/event/:eventId");
const screenSubmissionHandler = getRouteHandler("post", "/:id/screen");
const reScreenSubmissionHandler = getRouteHandler("post", "/:id/re-screen");
const batchScreenHandler = getRouteHandler(
  "post",
  "/event/:eventId/batch-screen"
);
const updateStatusHandler = getRouteHandler("put", "/:id/status");

function invoke(handler, { params = {}, body = {}, user, file } = {}) {
  const result = {};
  return new Promise((resolve) => {
    const req = { params, body, user, file };
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json(data) {
        result.data = data;
        resolve(result);
      },
    };

    Promise.resolve(
      handler(req, res, (err) => {
        result.error = err;
        resolve(result);
      })
    ).catch((err) => {
      result.error = err;
      resolve(result);
    });
  });
}

const originals = {
  submissionFind: Submission.find,
  submissionFindById: Submission.findById,
  submissionFindOne: Submission.findOne,
  submissionCreate: Submission.create,
  submissionFindOneAndUpdate: Submission.findOneAndUpdate,
  eventFindById: Event.findById,
  registrationFindOne: Registration.findOne,
  storageUpload: storageService.upload,
  storageDelete: storageService.delete,
  enqueue: screeningQueue.enqueue,
};

const eventId = new mongoose.Types.ObjectId();
const organizerId = new mongoose.Types.ObjectId();
const otherUserId = new mongoose.Types.ObjectId();
const submissionId = new mongoose.Types.ObjectId();
const roundId = new mongoose.Types.ObjectId();

const criteria = [
  { name: "Impact", weight: 60, description: "Real-world impact" },
  { name: "Technical", weight: 40, description: "Technical depth" },
];

function organizerUser(id = organizerId) {
  return { _id: id, role: "organizer" };
}

function adminUser() {
  return { _id: otherUserId, role: "admin" };
}

const lookupFailure = {
  enqueued: false,
  deduplicated: false,
  error: "submission lookup failed",
};

const activeScreeningRace = {
  enqueued: false,
  deduplicated: false,
  reason: "active_screening",
};

function submissionForScreening(overrides = {}) {
  return {
    _id: submissionId,
    projectTitle: "Screening project",
    status: "submitted",
    shortlistStatus: "pending",
    round: null,
    event: {
      _id: eventId,
      organizer: organizerId,
      evaluationCriteria: criteria,
    },
    participant: {
      _id: otherUserId,
      name: "Participant",
      email: "participant@example.test",
    },
    ...overrides,
  };
}

function useBatchScreenMocks(submissions, enqueueImpl) {
  Event.findById = async () => ({
    _id: eventId,
    organizer: organizerId,
    evaluationCriteria: criteria,
  });
  Submission.find = async () => submissions;
  Submission.findOneAndUpdate = async (filter, update) => {
    const source = submissions.find(
      (sub) => String(sub._id) === String(filter._id)
    );
    return source ? { ...source, ...update.$set } : null;
  };
  screeningQueue.enqueue = enqueueImpl;
}

function deadLetteredSubmission(overrides = {}) {
  return {
    _id: submissionId,
    projectTitle: "Dead-lettered project",
    status: "submitted",
    shortlistStatus: "pending",
    screeningStatus: "failed",
    screeningAttempts: 3,
    screeningFailedAt: new Date(),
    screeningLastError: "Rate limit reached",
    screeningDeadLetter: true,
    screeningDeadLetterAt: new Date(),
    screeningDeadLetterReason: "Rate limit reached",
    screeningDeadLetterMeta: {
      attempts: 3,
      lastErrorCode: "RATE_LIMIT",
      lastErrorStatus: 429,
      failedAt: new Date(),
      idempotencyKey: `${submissionId}:${roundId}:rubric`,
    },
    round: roundId,
    event: {
      _id: eventId,
      organizer: organizerId,
      evaluationCriteria: criteria,
    },
    ...overrides,
  };
}

describe("Screening DLQ routes", () => {
  before(() => {
    assert.ok(listDlqHandler);
    assert.ok(replayDlqHandler);
    assert.ok(createSubmissionHandler);
    assert.ok(screenSubmissionHandler);
    assert.ok(reScreenSubmissionHandler);
    assert.ok(batchScreenHandler);
    assert.ok(updateStatusHandler);
  });

  beforeEach(() => {
    Event.findById = async () => null;
    Submission.find = () => ({ select: async () => [] });
    Submission.findById = () => ({ populate: async () => null });
    Submission.findOneAndUpdate = async () => null;
    screeningQueue.enqueue = async () => ({ enqueued: true });
  });

  after(() => {
    Submission.find = originals.submissionFind;
    Submission.findById = originals.submissionFindById;
    Submission.findOne = originals.submissionFindOne;
    Submission.create = originals.submissionCreate;
    Submission.findOneAndUpdate = originals.submissionFindOneAndUpdate;
    Event.findById = originals.eventFindById;
    Registration.findOne = originals.registrationFindOne;
    storageService.upload = originals.storageUpload;
    storageService.delete = originals.storageDelete;
    screeningQueue.enqueue = originals.enqueue;
  });

  test("GET /event/:eventId/screening-dlq validates event id, existence, and ownership", async () => {
    let findCalls = 0;
    Submission.find = () => {
      findCalls += 1;
      return { select: async () => [] };
    };

    const invalid = await invoke(listDlqHandler, {
      params: { eventId: "not-an-object-id" },
      user: organizerUser(),
    });
    assert.equal(invalid.error?.statusCode, 404);

    const missing = await invoke(listDlqHandler, {
      params: { eventId: eventId.toString() },
      user: organizerUser(),
    });
    assert.equal(missing.error?.statusCode, 404);
    assert.match(missing.error.message, /Event not found/);

    Event.findById = async () => ({
      _id: eventId,
      organizer: organizerId,
    });

    const notOwner = await invoke(listDlqHandler, {
      params: { eventId: eventId.toString() },
      user: organizerUser(otherUserId),
    });
    assert.equal(notOwner.error?.statusCode, 403);
    assert.equal(findCalls, 0);

    const admin = await invoke(listDlqHandler, {
      params: { eventId: eventId.toString() },
      user: adminUser(),
    });
    assert.equal(admin.error, undefined);
    assert.equal(admin.status, 200);
    assert.equal(admin.data.success, true);
    assert.equal(admin.data.count, 0);
    assert.equal(findCalls, 1);
  });

  test("GET /event/:eventId/screening-dlq lists only dead-lettered submissions for the owner", async () => {
    const deadLetterDocs = [
      deadLetteredSubmission(),
      deadLetteredSubmission({ _id: new mongoose.Types.ObjectId() }),
    ];
    let capturedFilter = null;
    let capturedProjection = null;

    Event.findById = async () => ({
      _id: eventId,
      organizer: organizerId,
    });
    Submission.find = (filter) => {
      capturedFilter = filter;
      return {
        select: async (projection) => {
          capturedProjection = projection;
          return deadLetterDocs;
        },
      };
    };

    const result = await invoke(listDlqHandler, {
      params: { eventId: eventId.toString() },
      user: organizerUser(),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 200);
    assert.equal(result.data.success, true);
    assert.equal(result.data.count, 2);
    assert.equal(result.data.submissions, deadLetterDocs);
    assert.equal(String(capturedFilter.event), eventId.toString());
    assert.equal(capturedFilter.screeningDeadLetter, true);
    assert.match(capturedProjection, /screeningDeadLetterMeta/);
    assert.match(capturedProjection, /screeningIdempotencyKey/);
  });

  test("POST /:id/screening-dlq/replay validates id, existence, ownership, and submission state", async () => {
    let enqueueCalls = 0;
    screeningQueue.enqueue = async () => {
      enqueueCalls += 1;
      return { enqueued: true };
    };

    const invalidId = await invoke(replayDlqHandler, {
      params: { id: "not-an-object-id" },
      user: organizerUser(),
    });
    assert.equal(invalidId.error?.statusCode, 404);

    const missing = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(missing.error?.statusCode, 404);
    assert.match(missing.error.message, /Submission not found/);

    let current = deadLetteredSubmission();
    Submission.findById = () => ({ populate: async () => current });

    const notOwner = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(otherUserId),
    });
    assert.equal(notOwner.error?.statusCode, 403);
    assert.equal(enqueueCalls, 0);

    current = deadLetteredSubmission({ status: "screening" });
    const active = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(active.error?.statusCode, 409);
    assert.match(active.error.message, /actively in progress/i);
    assert.equal(enqueueCalls, 0);

    current = deadLetteredSubmission({ screeningDeadLetter: false });
    const notDeadLettered = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(notDeadLettered.error?.statusCode, 404);
    assert.match(notDeadLettered.error.message, /dead-letter queue/i);
    assert.equal(enqueueCalls, 0);
  });

  test("POST /:id/screening-dlq/replay atomically resets state and force-enqueues with round and rubric context", async () => {
    const submission = deadLetteredSubmission();
    let capturedFilter = null;
    let capturedUpdate = null;
    let capturedOptions = null;
    let enqueueArgs = null;

    Submission.findById = () => ({ populate: async () => submission });
    Submission.findOneAndUpdate = async (filter, update, options) => {
      capturedFilter = filter;
      capturedUpdate = update;
      capturedOptions = options;
      return {
        ...submission,
        ...update.$set,
      };
    };
    screeningQueue.enqueue = async (id, options) => {
      enqueueArgs = { id, options };
      return { enqueued: true, deduplicated: false };
    };

    const result = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 200);
    assert.equal(result.data.success, true);
    assert.match(result.data.message, /re-queued/i);
    assert.equal(result.data.submission.status, "screening_pending");
    assert.equal(result.data.submission.screeningStatus, "queued");
    assert.equal(result.data.submission.screeningDeadLetter, false);

    assert.equal(String(capturedFilter._id), submissionId.toString());
    assert.deepEqual(capturedFilter.status, { $ne: "screening" });
    assert.equal(capturedFilter.screeningDeadLetter, true);
    assert.deepEqual(capturedOptions, { new: true });

    const set = capturedUpdate.$set;
    assert.equal(set.status, "screening_pending");
    assert.equal(set.shortlistStatus, "pending");
    assert.equal(set.screeningStatus, "queued");
    assert.equal(set.screeningAttempts, 0);
    assert.equal(set.screeningClaimedAt, null);
    assert.equal(set.screeningLeaseToken, null);
    assert.equal(set.screeningRetryAt, null);
    assert.equal(set.screeningLastError, null);
    assert.equal(set.screeningFailedAt, null);
    assert.equal(set.screeningDeadLetter, false);
    assert.equal(set.screeningDeadLetterAt, null);
    assert.equal(set.screeningDeadLetterReason, null);
    assert.equal(set.screeningDeadLetterMeta, null);

    assert.ok(enqueueArgs);
    assert.equal(String(enqueueArgs.id), submissionId.toString());
    assert.equal(enqueueArgs.options.force, true);
    assert.equal(enqueueArgs.options.roundId, roundId.toString());
    assert.deepEqual(enqueueArgs.options.evaluationCriteria, criteria);
  });

  test("POST /:id/screening-dlq/replay allows admins and reports a lost atomic race as 409", async () => {
    const submission = deadLetteredSubmission();
    let enqueueCalls = 0;

    Submission.findById = () => ({ populate: async () => submission });
    screeningQueue.enqueue = async () => {
      enqueueCalls += 1;
      return { enqueued: true };
    };

    Submission.findOneAndUpdate = async (filter, update) => ({
      ...submission,
      ...update.$set,
    });

    const adminResult = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: adminUser(),
    });
    assert.equal(adminResult.error, undefined);
    assert.equal(adminResult.status, 200);
    assert.equal(enqueueCalls, 1);

    Submission.findOneAndUpdate = async () => null;
    const raced = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(raced.error?.statusCode, 409);
    assert.match(raced.error.message, /can no longer be replayed/i);
    assert.equal(enqueueCalls, 1);
  });

  test("POST / preserves a saved submission and reports screeningEnqueued=false when enqueue lookup fails", async () => {
    let createdPayload = null;
    const participantId = new mongoose.Types.ObjectId();

    Event.findById = async () => ({
      _id: eventId,
      title: "Test Event",
      status: "published",
      organizer: organizerId,
      evaluationCriteria: criteria,
    });
    Registration.findOne = async () => ({
      _id: new mongoose.Types.ObjectId(),
      participant: participantId,
      registrationType: "individual",
      status: "registered",
    });
    Submission.findOne = async () => null;
    storageService.upload = async () => "https://example.test/submission.pdf";
    storageService.delete = async () => {};
    Submission.create = async (payload) => {
      createdPayload = payload;
      return { _id: submissionId, ...payload };
    };
    screeningQueue.enqueue = async () => lookupFailure;

    const result = await invoke(createSubmissionHandler, {
      params: { eventId: eventId.toString() },
      user: {
        _id: participantId,
        role: "participant",
        name: "Participant",
        email: "participant@example.test",
      },
      body: {
        projectTitle: "Uploaded project",
        projectDescription: "Project description",
      },
      file: { originalname: "submission.pdf", size: 10 },
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 201);
    assert.ok(createdPayload);
    assert.equal(createdPayload.projectTitle, "Uploaded project");
    assert.equal(result.data.success, true);
    assert.equal(
      result.data.message,
      "Submission uploaded successfully, but AI screening could not be queued right now."
    );
    assert.equal(result.data.screeningEnqueued, false);
    assert.equal(String(result.data.submission._id), String(submissionId));
  });

  test("POST /:id/screen propagates enqueue context lookup failures as 500 and not_found as 404", async () => {
    const submission = submissionForScreening();
    Submission.findById = () => ({ populate: async () => submission });
    Submission.findOneAndUpdate = async (filter, update) => ({
      ...submission,
      ...update.$set,
    });
    screeningQueue.enqueue = async () => lookupFailure;

    const failed = await invoke(screenSubmissionHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(failed.error?.statusCode, 500);
    assert.match(failed.error.message, /queue AI screening/i);

    screeningQueue.enqueue = async () => ({
      enqueued: false,
      deduplicated: false,
      reason: "not_found",
    });
    const missing = await invoke(screenSubmissionHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(missing.error?.statusCode, 404);
    assert.match(missing.error.message, /Submission not found/);
  });

  test("POST /:id/re-screen returns 409 when enqueue hits an active screening race", async () => {
    const submission = submissionForScreening();
    Submission.findById = () => ({ populate: async () => submission });
    Submission.findOneAndUpdate = async (filter, update) => ({
      ...submission,
      ...update.$set,
    });
    screeningQueue.enqueue = async () => activeScreeningRace;

    const result = await invoke(reScreenSubmissionHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });

    assert.equal(result.error?.statusCode, 409);
    assert.match(result.error.message, /already in progress/i);
  });

  test("POST /:id/screening-dlq/replay propagates enqueue failures with reason-aware status codes", async () => {
    const submission = deadLetteredSubmission();
    Submission.findById = () => ({ populate: async () => submission });
    Submission.findOneAndUpdate = async (filter, update) => ({
      ...submission,
      ...update.$set,
    });

    screeningQueue.enqueue = async () => lookupFailure;
    const lookupFailed = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(lookupFailed.error?.statusCode, 500);

    screeningQueue.enqueue = async () => activeScreeningRace;
    const raced = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(raced.error?.statusCode, 409);
    assert.match(raced.error.message, /already in progress/i);

    screeningQueue.enqueue = async () => ({
      enqueued: false,
      deduplicated: false,
      reason: "not_found",
    });
    const missing = await invoke(replayDlqHandler, {
      params: { id: submissionId.toString() },
      user: organizerUser(),
    });
    assert.equal(missing.error?.statusCode, 404);
  });

  test("POST /event/:eventId/batch-screen returns 500 with failed details when all enqueues fail", async () => {
    const sub = submissionForScreening();
    useBatchScreenMocks([sub], async () => lookupFailure);

    const result = await invoke(batchScreenHandler, {
      params: { eventId: eventId.toString() },
      user: organizerUser(),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 500);
    assert.equal(result.data.success, false);
    assert.equal(result.data.count, 0);
    assert.equal(result.data.skippedClaimedCount, 0);
    assert.equal(result.data.failedCount, 1);
    assert.equal(result.data.failed.length, 1);
    assert.equal(String(result.data.failed[0].submissionId), String(submissionId));
    assert.equal(result.data.failed[0].reason, "enqueue_failed");
    assert.equal(result.data.failed[0].error, "submission lookup failed");
  });

  test("POST /event/:eventId/batch-screen returns 207 for partial failures and counts active screening races as skipped", async () => {
    const enqueuedSub = submissionForScreening();
    const racedSub = submissionForScreening({
      _id: new mongoose.Types.ObjectId(),
    });
    const failedSub = submissionForScreening({
      _id: new mongoose.Types.ObjectId(),
    });
    const enqueueResults = [
      { enqueued: true, deduplicated: false },
      activeScreeningRace,
      lookupFailure,
    ];
    useBatchScreenMocks(
      [enqueuedSub, racedSub, failedSub],
      async () => enqueueResults.shift()
    );

    const result = await invoke(batchScreenHandler, {
      params: { eventId: eventId.toString() },
      user: organizerUser(),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 207);
    assert.equal(result.data.success, false);
    assert.equal(result.data.count, 1);
    assert.equal(result.data.skippedClaimedCount, 1);
    assert.equal(result.data.failedCount, 1);
    assert.equal(result.data.failed.length, 1);
    assert.equal(
      String(result.data.failed[0].submissionId),
      String(failedSub._id)
    );
    assert.equal(result.data.failed[0].reason, "enqueue_failed");
    assert.equal(result.data.failed[0].error, "submission lookup failed");
  });

  test("POST /event/:eventId/batch-screen succeeds with skippedClaimedCount when every enqueue loses an active screening race", async () => {
    const subA = submissionForScreening();
    const subB = submissionForScreening({
      _id: new mongoose.Types.ObjectId(),
    });
    useBatchScreenMocks([subA, subB], async () => activeScreeningRace);

    const result = await invoke(batchScreenHandler, {
      params: { eventId: eventId.toString() },
      user: organizerUser(),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 200);
    assert.equal(result.data.success, true);
    assert.equal(result.data.count, 0);
    assert.equal(result.data.skippedClaimedCount, 2);
    assert.equal(result.data.failedCount, 0);
    assert.equal(result.data.failed, undefined);
  });

  test("PUT /:id/status returns 500 when enqueue context lookup fails for screening_pending", async () => {
    const existing = submissionForScreening();
    Submission.findById = () => ({
      populate: () => ({
        populate: async () => existing,
      }),
    });
    Submission.findOneAndUpdate = () => ({
      populate: () => ({
        populate: async () => ({
          ...existing,
          status: "screening_pending",
          screeningStatus: "queued",
        }),
      }),
    });
    screeningQueue.enqueue = async () => lookupFailure;

    const result = await invoke(updateStatusHandler, {
      params: { id: submissionId.toString() },
      body: { status: "screening_pending" },
      user: adminUser(),
    });

    assert.equal(result.error?.statusCode, 500);
    assert.match(result.error.message, /queue AI screening/i);
  });
});

after(() => {
  emailService.sendMailHelper = originalSendMailHelper;
  if (originalConfirmationTemplate) {
    Object.defineProperty(
      emailTemplates,
      "submissionConfirmationTemplate",
      originalConfirmationTemplate
    );
  } else {
    delete emailTemplates.submissionConfirmationTemplate;
  }
});
