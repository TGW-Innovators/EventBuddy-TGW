const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const User = require("../models/User");

const mongoUri = process.env.TEST_MONGO_URI;
const jwtSecret = "registration-test-secret-not-used-in-production";
const solo = { registrationType: "solo" };
const teammateEmail = "teammate@example.test";
const team = {
  registrationType: "team",
  teamName: "Team One",
  teamMembers: [{ name: "Teammate", email: teammateEmail }],
};

describe("Event registration capacity", { skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB replica set" }, () => {
  const dbName = `registration_test_${randomUUID()}`;
  const servers = [];
  const baseUrls = [];
  let organizer;
  let participants;

  before(async () => {
    await mongoose.connect(mongoUri, { dbName, serverSelectionTimeoutMS: 5000 });
    await Promise.all([Event.init(), Registration.init(), User.init()]);
    const users = await User.insertMany(
      Array.from({ length: 9 }, (_, index) => ({
        name: `Test User ${index}`,
        email: `user${index}@example.test`,
        role: index === 0 ? "organizer" : "participant",
        authProvider: "google",
        isVerified: true,
      }))
    );
    [organizer, ...participants] = users;

    for (let index = 0; index < 2; index++) {
      const server = fork(join(__dirname, "fixtures", "registrationServer.js"), {
        env: {
          ...process.env,
          NODE_ENV: "test",
          JWT_SECRET: jwtSecret,
          REGISTRATION_TEST_DB: dbName,
        },
      });
      servers.push(server);
      const [port] = await once(server, "message", { signal: AbortSignal.timeout(10000) });
      baseUrls.push(`http://127.0.0.1:${port}/api/registrations`);
    }
  });

  after(async () => {
    await Promise.all(servers.map(async (server) => {
      if (!server.connected) return;
      const exited = once(server, "exit");
      server.disconnect();
      await exited;
    }));
    if (mongoose.connection.readyState === 1) {
      try {
        await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    }
  });

  function createEvent(maxParticipants) {
    return Event.create({
      organizer: organizer._id,
      title: "Capacity test event",
      description: "Registration integration fixture",
      eventStart: new Date("2099-01-01"),
      eventEnd: new Date("2099-01-02"),
      status: "published",
      maxParticipants,
    });
  }

  async function request(event, participant, { method = "POST", payload = solo, instance = 0 } = {}) {
    const response = await fetch(`${baseUrls[instance]}/event/${event.id}`, {
      method,
      headers: {
        authorization: `Bearer ${jwt.sign({ id: participant.id }, jwtSecret)}`,
        "content-type": "application/json",
      },
      body: method === "POST" ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    return { status: response.status, body: await response.json() };
  }

  async function respondToInvitation(registrationId, action) {
    const params = new URLSearchParams({ email: teammateEmail, action });
    const response = await fetch(`${baseUrls[0]}/invitation/${registrationId}/respond?${params}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 302);
    return new URL(response.headers.get("location")).searchParams.get("status");
  }

  test("a persisted solo registration fills a one-seat event", async () => {
    const event = await createEvent(1);
    assert.equal((await request(event, participants[0])).status, 201);
    const rejected = await request(event, participants[1]);
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.message, /fully booked/);
    const registrations = await Registration.find({ event: event._id });
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].registrationType, "solo");
    assert.equal(registrations[0].status, "registered");
  });

  test("pending teams reserve seats and confirmed teams count the leader once", async () => {
    const event = await createEvent(3);
    const pending = await request(event, participants[0], { payload: team });
    assert.equal(pending.status, 201);
    assert.equal(pending.body.registration.status, "pending");

    const tooLarge = await request(event, participants[1], { payload: team });
    assert.equal(tooLarge.status, 400);
    assert.match(tooLarge.body.message, /fully booked/);

    const registrationId = pending.body.registration._id;
    assert.equal(await respondToInvitation(registrationId, "accept"), "accepted");
    const confirmed = await Registration.findById(registrationId);
    assert.equal(confirmed.status, "registered");
    assert.equal(confirmed.teamMembers.length, 2);
    assert.equal(confirmed.teamMembers[0].user.toString(), participants[0].id);

    assert.equal((await request(event, participants[1])).status, 201);
    const rejected = await request(event, participants[2]);
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.message, /fully booked/);
    assert.equal(await Registration.countDocuments({ event: event._id }), 2);
  });

  test("cancellation releases team seats and re-registration reuses the same record", async () => {
    const event = await createEvent(2);
    const pending = await request(event, participants[0], { payload: team });
    assert.equal(pending.status, 201);
    const registrationId = pending.body.registration._id;

    assert.equal((await request(event, participants[0], { method: "DELETE" })).status, 200);
    assert.equal((await Registration.findById(registrationId)).status, "cancelled");
    assert.equal(await respondToInvitation(registrationId, "accept"), "error");
    assert.equal((await request(event, participants[1])).status, 201);

    const renewed = await request(event, participants[0]);
    assert.equal(renewed.status, 201);
    assert.equal(renewed.body.registration._id, registrationId);
    const registration = await Registration.findById(registrationId);
    assert.equal(registration.status, "registered");
    assert.equal(registration.registrationType, "solo");
    assert.equal(registration.teamMembers.length, 0);

    const duplicate = await request(event, participants[0]);
    assert.equal(duplicate.status, 400);
    assert.match(duplicate.body.message, /already registered/);
    assert.equal(await Registration.countDocuments({ event: event._id }), 2);
  });

  test("declining an invitation releases the entire team's reservation", async () => {
    const event = await createEvent(2);
    const pending = await request(event, participants[0], { payload: team });
    assert.equal(pending.status, 201);
    const registrationId = pending.body.registration._id;

    assert.equal(await respondToInvitation(registrationId, "decline"), "declined");
    assert.equal((await Registration.findById(registrationId)).status, "cancelled");
    assert.equal((await request(event, participants[1], { payload: team, instance: 1 })).status, 201);
  });

  test("concurrent requests to two backend processes cannot overbook shared capacity", async () => {
    const event = await createEvent(3);
    assert.equal((await request(event, participants[0])).status, 201);
    const results = await Promise.all(participants.slice(1).map((participant, index) =>
      request(event, participant, { payload: team, instance: index % baseUrls.length })
    ));

    assert.equal(results.filter(({ status }) => status === 201).length, 1, JSON.stringify(results));
    for (const result of results.filter(({ status }) => status !== 201)) {
      assert.equal(result.status, 400);
      assert.match(result.body.message, /fully booked/);
    }

    const registrations = await Registration.find({ event: event._id }).sort("registrationType");
    assert.equal(registrations.length, 2);
    assert.equal(registrations[0].status, "registered");
    assert.equal(registrations[1].status, "pending");
    assert.equal(registrations[1].teamMembers.length, 2);
  });
});
