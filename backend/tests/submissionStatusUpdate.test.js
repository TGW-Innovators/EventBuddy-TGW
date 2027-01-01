const { describe, test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Submission = require("../models/Submission");
const screeningQueue = require("../utils/screeningQueue");
const emailService = require("../utils/emailService");
const notificationService = require("../utils/notificationService");
const submissionsRouter = require("../routes/submissions");

const updateStatusHandler = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/:id/status" && route.methods.put
).route.stack.at(-1).handle;

function invokeUpdateStatus({ id, body, user }) {
  const req = {
    params: { id },
    body,
    user: user || { _id: new mongoose.Types.ObjectId(), role: "admin" },
  };
  const result = {};
  return new Promise((resolve) => {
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
    updateStatusHandler(req, res, (err) => {
      result.error = err;
      resolve(result);
    }).catch((err) => {
      result.error = err;
      resolve(result);
    });
  });
}

describe("PUT /api/submissions/:id/status screening synchronization", () => {
  let origFindById;
  let origFindOneAndUpdate;
  let origEnqueue;
  let origSendMail;
  let origCreateNotification;

  beforeEach(() => {
    origFindById = Submission.findById;
    origFindOneAndUpdate = Submission.findOneAndUpdate;
    origEnqueue = screeningQueue.enqueue;
    origSendMail = emailService.sendMailHelper;
    origCreateNotification = notificationService.createNotification;
    emailService.sendMailHelper = async () => {};
    notificationService.createNotification = async () => null;
  });

  afterEach(() => {
    Submission.findById = origFindById;
    Submission.findOneAndUpdate = origFindOneAndUpdate;
    screeningQueue.enqueue = origEnqueue;
    emailService.sendMailHelper = origSendMail;
    notificationService.createNotification = origCreateNotification;
  });

  test("rejects invalid submission ID and invalid status via Zod", async () => {
    const badId = await invokeUpdateStatus({ id: "not-an-id", body: { status: "screened" } });
    assert.equal(badId.error?.statusCode, 400);

    const validId = new mongoose.Types.ObjectId().toString();
    const badStatus = await invokeUpdateStatus({ id: validId, body: { status: "screening" } });
    assert.equal(badStatus.error?.statusCode, 400);
  });

  test("returns 409 Conflict when submission is actively being screened", async () => {
    const subId = new mongoose.Types.ObjectId().toString();
    const organizerId = new mongoose.Types.ObjectId();

    Submission.findById = () => ({
      populate: () => ({
        populate: async () => ({
          _id: subId,
          status: "screening",
          screeningStatus: "processing",
          event: { _id: new mongoose.Types.ObjectId(), organizer: organizerId },
          participant: { _id: new mongoose.Types.ObjectId(), email: "p@example.com" },
        }),
      }),
    });

    const res = await invokeUpdateStatus({
      id: subId,
      body: { status: "under_review" },
      user: { _id: organizerId, role: "organizer" },
    });

    assert.equal(res.error?.statusCode, 409);
    assert.match(res.error.message, /actively in progress/i);
  });

  test("resets screening metadata and enqueues when transitioning to screening_pending", async () => {
    const subId = new mongoose.Types.ObjectId().toString();
    const organizerId = new mongoose.Types.ObjectId();
    let capturedFilter = null;
    let capturedUpdate = null;
    let enqueuedId = null;

    const existing = {
      _id: subId,
      projectTitle: "Test Project",
      status: "submitted",
      shortlistStatus: "pending",
      screeningStatus: "failed",
      screeningAttempts: 3,
      event: { _id: new mongoose.Types.ObjectId(), organizer: organizerId },
      participant: { _id: new mongoose.Types.ObjectId(), email: "p@example.com" },
    };

    Submission.findById = () => ({
      populate: () => ({
        populate: async () => existing,
      }),
    });

    Submission.findOneAndUpdate = (filter, update) => {
      capturedFilter = filter;
      capturedUpdate = update;
      return {
        populate: () => ({
          populate: async () => ({
            ...existing,
            ...update.$set,
          }),
        }),
      };
    };

    screeningQueue.enqueue = async (id) => {
      enqueuedId = id;
    };

    const res = await invokeUpdateStatus({
      id: subId,
      body: { status: "screening_pending" },
      user: { _id: organizerId, role: "organizer" },
    });

    assert.equal(res.status, 200);
    assert.deepEqual(capturedFilter.status, { $ne: "screening" });
    assert.equal(capturedUpdate.$set.status, "screening_pending");
    assert.equal(capturedUpdate.$set.screeningStatus, "queued");
    assert.equal(capturedUpdate.$set.screeningAttempts, 0);
    assert.equal(capturedUpdate.$set.screeningLeaseToken, null);
    assert.equal(capturedUpdate.$set.screeningClaimedAt, null);
    assert.equal(capturedUpdate.$set.screeningLastError, null);
    assert.equal(enqueuedId, subId);
  });
});
