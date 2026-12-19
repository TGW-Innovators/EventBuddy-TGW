const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const User = require("../models/User");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const emailService = require("../utils/emailService");
const emailTemplates = require("../templates/emails/emailTemplates");

const mongoUri = process.env.TEST_MONGO_URI;

const submissionsRouter = require("../routes/submissions");
const createSubmission = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.post
).route.stack.at(-1).handle;

function submitRequest(eventId, user, fileUrl) {
  const req = {
    params: { eventId: String(eventId) },
    user,
    body: { projectTitle: "Concurrent Project", projectDescription: "Two teammates race" },
    file: { originalname: "submission.pdf", size: 10 },
  };
  const result = {};
  let settle;
  const res = {
    status(code) {
      result.status = code;
      return this;
    },
    json(data) {
      result.data = data;
      settle(result);
    },
  };
  return new Promise((resolve) => {
    let settled = false;
    settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    createSubmission(req, res, (error) => {
      result.error = error;
      settle(result);
    }).catch((error) => {
      result.error = error;
      settle(result);
    });
  });
}

describe(
  "Concurrent team submission creation",
  { skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server" },
  () => {
    // MongoDB database names are limited to 63 characters; the UUID adds 36.
    const dbName = `submission_race_${randomUUID()}`;
    const originalTemplate = Object.getOwnPropertyDescriptor(
      emailTemplates,
      "submissionConfirmationTemplate"
    );

    before(async () => {
      await mongoose.connect(mongoUri, { dbName, serverSelectionTimeoutMS: 5000 });
      await Promise.all([Event.init(), Registration.init(), Submission.init(), User.init()]);
      Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", {
        value: () => "<p>Submission received</p>",
        configurable: true,
      });
    });

    after(async () => {
      if (originalTemplate) {
        Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", originalTemplate);
      } else {
        delete emailTemplates.submissionConfirmationTemplate;
      }
      if (mongoose.connection.readyState === 1) {
        try {
          await mongoose.connection.dropDatabase();
        } finally {
          await mongoose.disconnect();
        }
      }
    });

    test("two teammates submitting at the same time create one submission and remove the losing upload", async (t) => {
      const organizerId = new mongoose.Types.ObjectId();
      const teammateAId = new mongoose.Types.ObjectId();
      const teammateBId = new mongoose.Types.ObjectId();
      const event = await Event.create({
        organizer: organizerId,
        title: "Concurrency Event",
        description: "Team submission race",
        eventStart: new Date("2099-01-01"),
        eventEnd: new Date("2099-01-02"),
        status: "published",
      });
      const registration = await Registration.create({
        event: event._id,
        participant: teammateAId,
        registrationType: "team",
        teamName: "Race Team",
        teamMembers: [
          { name: "Teammate A", email: "a@example.test", status: "accepted", user: teammateAId },
          { name: "Teammate B", email: "b@example.test", status: "accepted", user: teammateBId },
        ],
        status: "registered",
      });

      const uploads = [];
      const gate = Promise.withResolvers();
      const upload = t.mock.method(storageService, "upload", async () => {
        const url = `uploads/race-${uploads.length + 1}.pdf`;
        uploads.push(url);
        if (uploads.length === 2) gate.resolve();
        await gate.promise;
        return url;
      });
      const remove = t.mock.method(storageService, "delete", async () => true);
      t.mock.method(screeningQueue, "enqueue", () => {});
      t.mock.method(emailService, "sendMailHelper", async () => {});

      const results = await Promise.all([
        submitRequest(event._id, { _id: teammateAId, name: "Teammate A", email: "a@example.test" }),
        submitRequest(event._id, { _id: teammateBId, name: "Teammate B", email: "b@example.test" }),
      ]);

      assert.equal(upload.mock.callCount(), 2);
      const created = results.filter((result) => result.status === 201);
      const rejected = results.filter((result) => result.error);
      assert.equal(created.length, 1, JSON.stringify(results));
      assert.equal(rejected.length, 1, JSON.stringify(results));
      assert.equal(rejected[0].error.statusCode, 400);
      assert.match(rejected[0].error.message, /already exists for this team or competitor/);
      assert.equal(await Submission.countDocuments({ event: event._id, registration: registration._id }), 1);
      assert.equal(remove.mock.callCount(), 1);

      const saved = await Submission.findOne({ event: event._id });
      assert.equal(saved.registration.toString(), registration._id.toString());
      assert.equal(remove.mock.calls[0].arguments[0], uploads.find((url) => url !== saved.fileUrl));
    });
  }
);
