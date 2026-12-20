const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, beforeEach, describe, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const communityRoutes = require("../routes/community");
const { errorHandler } = require("../utils/errorHandler");
const Community = require("../models/Community");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const User = require("../models/User");

const mongoUri = process.env.TEST_MONGO_URI;
const models = [Community, Event, Registration, User];

describe("Race-safe community creation against MongoDB (#184)", {
  skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB instance",
}, () => {
  let server;
  let baseUrl;
  let organizer;
  const originalSecret = process.env.JWT_SECRET;

  before(async () => {
    process.env.JWT_SECRET ||= "community-race-integration-test-secret";
    await mongoose.connect(mongoUri, {
      dbName: "community_race_test_" + new mongoose.Types.ObjectId().toString(),
    });
    // Build the real unique { event: 1 } index before any request runs.
    await Promise.all(models.map((model) => model.init()));

    const app = express();
    app.use("/api/community", communityRoutes);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = "http://127.0.0.1:" + server.address().port;
  });

  beforeEach(async () => {
    await Promise.all(models.map((model) => model.deleteMany({})));
    organizer = await createUser("Organizer", "organizer");
  });

  after(async () => {
    try {
      if (server) await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
      if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
      if (originalSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = originalSecret;
    }
  });

  async function createUser(name, role) {
    const { insertedId } = await User.collection.insertOne({
      name,
      email: `${name.toLowerCase().replace(/\s+/g, ".")}@example.test`,
      role,
      isVerified: true,
      avatar: "",
    });
    return insertedId;
  }

  async function createEvent() {
    const { insertedId } = await Event.collection.insertOne({
      title: "Race Hack",
      organizer,
      status: "published",
      visibility: "public",
      bannerUrl: "",
      judges: [],
    });
    return insertedId;
  }

  async function createRegisteredParticipant(event, name) {
    const participant = await createUser(name, "participant");
    await Registration.collection.insertOne({ event, participant, status: "registered", teamMembers: [] });
    return participant;
  }

  function requestCommunity(event, user) {
    const token = jwt.sign({ id: user.toString() }, process.env.JWT_SECRET);
    return fetch(`${baseUrl}/api/community/event/${event}`, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(10000),
    });
  }

  async function storedMemberIds(event) {
    const communities = await Community.find({ event }).lean();
    assert.equal(communities.length, 1, "exactly one community is persisted for the event");
    return communities[0].members.map((member) => String(member.user)).sort();
  }

  test("two simultaneous first-time requests share one persisted community and both users join it", async (t) => {
    const event = await createEvent();
    const participant = await createRegisteredParticipant(event, "Participant");

    // Hold both initial reads until each request has missed the community, so both
    // reach Community.create() and the real unique index has to reject one insert.
    const findOne = Community.findOne.bind(Community);
    const bothRead = Promise.withResolvers();
    let initialReads = 0;
    t.mock.method(Community, "findOne", async (...args) => {
      const result = await findOne(...args);
      if (initialReads < 2) {
        initialReads += 1;
        if (initialReads === 2) bothRead.resolve();
        await bothRead.promise;
      }
      return result;
    });
    const create = Community.create.bind(Community);
    const creates = [];
    t.mock.method(Community, "create", (...args) => {
      const attempt = create(...args);
      creates.push(attempt);
      return attempt;
    });

    const responses = await Promise.all([
      requestCommunity(event, organizer),
      requestCommunity(event, participant),
    ]);
    const bodies = await Promise.all(responses.map((response) => response.json()));

    assert.deepEqual(responses.map((response) => response.status), [200, 200], JSON.stringify(bodies));
    const persisted = await Community.collection.findOne({ event });
    for (const body of bodies) {
      assert.equal(body.success, true);
      assert.equal(String(body.community._id), String(persisted._id));
    }

    // Both requests attempted to insert; MongoDB's unique index rejected exactly one.
    const outcomes = await Promise.allSettled(creates);
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(outcomes.find((outcome) => outcome.status === "rejected").reason.code, 11000);

    assert.deepEqual(await storedMemberIds(event), [String(organizer), String(participant)].sort());
  });

  test("a burst of simultaneous first-time requests persists one community with every user as a member", async () => {
    const event = await createEvent();
    const participants = await Promise.all(
      Array.from({ length: 8 }, (_, index) => createRegisteredParticipant(event, `Participant ${index}`))
    );

    const responses = await Promise.all(
      [organizer, ...participants].map((user) => requestCommunity(event, user))
    );
    const bodies = await Promise.all(responses.map((response) => response.json()));

    assert.ok(responses.every((response) => response.status === 200), JSON.stringify(bodies));
    assert.equal(new Set(bodies.map((body) => String(body.community._id))).size, 1);
    assert.deepEqual(
      await storedMemberIds(event),
      [organizer, ...participants].map(String).sort()
    );
  });
});
