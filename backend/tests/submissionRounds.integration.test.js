const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const emailService = require("../utils/emailService");
const emailTemplates = require("../templates/emails/emailTemplates");
const { migrateSubmissionUniqueIndexes } = require("../utils/submissionIndexes");

const mongoUri = process.env.TEST_MONGO_URI;

const submissionsRouter = require("../routes/submissions");
const createSubmission = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.post
).route.stack.at(-1).handle;

async function submit(eventId, user, roundId) {
  const req = {
    params: { eventId: String(eventId) },
    user,
    body: {
      projectTitle: "Round Project",
      projectDescription: "Submitted per round",
      repoUrl: "https://github.com/example/round-project",
      ...(roundId ? { roundId: String(roundId) } : {}),
    },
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

describe(
  "Round-scoped submissions against MongoDB (#186)",
  { skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server" },
  () => {
    // MongoDB database names are limited to 63 characters; the UUID adds 36.
    const dbName = `submission_rounds_${randomUUID()}`;
    const originalTemplate = Object.getOwnPropertyDescriptor(emailTemplates, "submissionConfirmationTemplate");
    const teammateA = { _id: new mongoose.Types.ObjectId(), name: "Teammate A", email: "a@example.test" };
    const teammateB = { _id: new mongoose.Types.ObjectId(), name: "Teammate B", email: "b@example.test" };
    let event;
    let roundOne;
    let roundTwo;

    before(async () => {
      await mongoose.connect(mongoUri, { dbName, serverSelectionTimeoutMS: 5000 });
      await Promise.all([Event.init(), Registration.init(), Round.init(), Submission.init()]);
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

    beforeEach(async (t) => {
      await Promise.all([Event, Registration, Round, Submission].map((model) => model.deleteMany({})));
      let uploads = 0;
      t.mock.method(storageService, "upload", async () => `uploads/round-${++uploads}.pdf`);
      t.mock.method(storageService, "delete", async () => true);
      t.mock.method(screeningQueue, "enqueue", () => {});
      t.mock.method(emailService, "sendMailHelper", async () => {});

      event = await Event.create({
        organizer: new mongoose.Types.ObjectId(),
        title: "Multi-round Event",
        description: "Rounds",
        eventStart: new Date("2099-01-01"),
        eventEnd: new Date("2099-01-02"),
        status: "published",
      });
      [roundOne, roundTwo] = await Round.create([
        { event: event._id, name: "Round 1", order: 1, status: "active" },
        { event: event._id, name: "Round 2", order: 2, status: "active" },
      ]);
      await Registration.create({
        event: event._id,
        participant: teammateA._id,
        registrationType: "team",
        teamName: "Round Team",
        teamMembers: [
          { name: teammateA.name, email: teammateA.email, status: "accepted", user: teammateA._id },
          { name: teammateB.name, email: teammateB.email, status: "accepted", user: teammateB._id },
        ],
        status: "registered",
      });
    });

    test("a team that submitted in Round 1 can submit in Round 2, once per round", async () => {
      const first = await submit(event._id, teammateA, roundOne._id);
      const second = await submit(event._id, teammateB, roundTwo._id);
      const repeat = await submit(event._id, teammateA, roundTwo._id);

      assert.equal(first.status, 201, first.error?.message);
      assert.equal(second.status, 201, second.error?.message);
      assert.equal(repeat.error?.statusCode, 400);
      assert.match(repeat.error.message, /already exists for this round/);
      assert.deepEqual(
        (await Submission.find({ event: event._id }).sort({ createdAt: 1 }).lean()).map((s) => String(s.round)),
        [String(roundOne._id), String(roundTwo._id)]
      );
    });

    test("the round-scoped unique indexes reject a same-round duplicate written past the route check", async () => {
      const first = await submit(event._id, teammateA, roundOne._id);
      assert.equal(first.status, 201);
      const saved = await Submission.findById(first.data.submission._id).lean();
      const { _id, createdAt, updatedAt, ...copy } = saved;

      // Same registration, same round: rejected by { event, registration, round }.
      await assert.rejects(
        Submission.collection.insertOne({ ...copy, participant: teammateB._id }),
        (err) => err.code === 11000 && /event_1_registration_1_round_1/.test(err.message)
      );
      // Same registration, next round: allowed.
      await Submission.collection.insertOne({ ...copy, participant: teammateB._id, round: roundTwo._id });
    });

    test("event-level submissions without a round stay one per team", async () => {
      const first = await submit(event._id, teammateA);
      const second = await submit(event._id, teammateB);

      assert.equal(first.status, 201);
      assert.equal(second.error?.statusCode, 400);
      assert.match(second.error.message, /already exists for this team or competitor/);
    });

    test("migration replaces legacy one-per-event indexes with round-scoped ones", async () => {
      await Submission.collection.dropIndexes();
      await Submission.collection.createIndex({ event: 1, participant: 1 }, { unique: true });
      await Submission.collection.createIndex(
        { event: 1, registration: 1 },
        { unique: true, partialFilterExpression: { registration: { $exists: true } } }
      );

      const { droppedLegacyIndexes } = await migrateSubmissionUniqueIndexes();
      const names = (await Submission.collection.indexes()).map((index) => index.name);

      assert.deepEqual(droppedLegacyIndexes.sort(), ["event_1_participant_1", "event_1_registration_1"]);
      assert.ok(!names.includes("event_1_participant_1"));
      assert.ok(!names.includes("event_1_registration_1"));
      assert.ok(names.includes("event_1_participant_1_round_1"));
      assert.ok(names.includes("event_1_registration_1_round_1"));

      // Idempotent: a second run drops nothing.
      assert.deepEqual((await migrateSubmissionUniqueIndexes()).droppedLegacyIndexes, []);
    });
  }
);
