const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, describe, test } = require("node:test");
const { randomUUID } = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const eventRoutes = require("../routes/events");
const { errorHandler } = require("../utils/errorHandler");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const User = require("../models/User");

const mongoUri = process.env.TEST_MONGO_URI;

describe("Event recommendations against MongoDB (#178)", {
  skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server",
}, () => {
  let server;
  let baseUrl;
  const originalSecret = process.env.JWT_SECRET;

  before(async () => {
    process.env.JWT_SECRET ||= "event-recommendations-integration-test-secret";
    // MongoDB database names are limited to 63 characters; the UUID adds 36.
    await mongoose.connect(mongoUri, { dbName: `recommendations_${randomUUID()}` });
    await Promise.all([Event.init(), Registration.init(), User.init()]);

    const app = express();
    app.use("/api/events", eventRoutes);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = "http://127.0.0.1:" + server.address().port;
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

  async function insertUser(name) {
    const { insertedId } = await User.collection.insertOne({
      name,
      email: `${name}@example.test`,
      role: "participant",
      isVerified: true,
      skills: [],
    });
    return insertedId;
  }

  async function insertEvent(title, organizer) {
    const { insertedId } = await Event.collection.insertOne({
      title,
      description: title,
      category: "General",
      organizer,
      status: "published",
      visibility: "public",
    });
    return insertedId;
  }

  test("excludes only events with an active leader registration or accepted team membership", async () => {
    const viewer = await insertUser("viewer");
    const leader = await insertUser("leader");
    const organizer = await insertUser("organizer");
    const viewerEmail = "viewer@example.test";

    // Each case: [event title, registration document, should the event be recommended?]
    const cases = [
      ["Cancelled leader", { participant: viewer, status: "cancelled" }, true],
      ["Pending leader", { participant: viewer, status: "pending" }, false],
      ["Waitlisted leader", { participant: viewer, status: "waitlisted" }, false],
      ["Registered leader", { participant: viewer, status: "registered" }, false],
      ["Accepted member by user", {
        participant: leader, status: "registered",
        teamMembers: [{ name: "Viewer", email: viewerEmail, status: "accepted", user: viewer }],
      }, false],
      ["Accepted member by email", {
        participant: leader, status: "waitlisted",
        teamMembers: [{ name: "Viewer", email: viewerEmail, status: "accepted", user: null }],
      }, false],
      ["Pending team invite", {
        participant: leader, status: "registered",
        teamMembers: [{ name: "Viewer", email: viewerEmail, status: "pending", user: viewer }],
      }, true],
      ["Declined team invite", {
        participant: leader, status: "registered",
        teamMembers: [{ name: "Viewer", email: viewerEmail, status: "declined", user: viewer }],
      }, true],
      ["Accepted member of cancelled team", {
        participant: leader, status: "cancelled",
        teamMembers: [{ name: "Viewer", email: viewerEmail, status: "accepted", user: viewer }],
      }, true],
      ["Someone else's registration", { participant: leader, status: "registered" }, true],
      ["No registration", null, true],
    ];

    for (const [title, registration] of cases) {
      const event = await insertEvent(title, organizer);
      if (registration) {
        await Registration.collection.insertOne({ event, registrationType: "solo", teamMembers: [], ...registration });
      }
    }

    const token = jwt.sign({ id: viewer.toString() }, process.env.JWT_SECRET);
    const response = await fetch(`${baseUrl}/api/events/recommended`, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(10000),
    });
    const body = await response.json();

    assert.equal(response.status, 200, JSON.stringify(body));
    assert.deepEqual(
      body.events.map((event) => event.title).sort(),
      cases.filter(([, , recommended]) => recommended).map(([title]) => title).sort()
    );
  });
});
