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

  function teamFor(index) {
    return {
      registrationType: "team",
      teamName: `Team ${index}`,
      teamMembers: [{ name: `Teammate ${index}`, email: `teammate-${index}@example.test` }],
    };
  }

  async function respondToInvitation(registrationId, action, email = teammateEmail) {
    const params = new URLSearchParams({ email, action });
    const response = await fetch(`${baseUrls[0]}/invitation/${registrationId}/respond?${params}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 302);
    return new URL(response.headers.get("location")).searchParams.get("status");
  }

  test("a persisted solo registration fills a one-seat event and waitlists overflow", async () => {
    const event = await createEvent(1);
    const first = await request(event, participants[0]);
    assert.equal(first.status, 201);
    assert.equal(first.body.registration.status, "registered");

    const overflow = await request(event, participants[1]);
    assert.equal(overflow.status, 201);
    assert.equal(overflow.body.registration.status, "waitlisted");

    const updatedEvent = await Event.findById(event._id);
    assert.equal(updatedEvent.registeredParticipantCount, 1);
  });

  test("accepted-only policy: pending teams do not reserve seats until all teammates accept", async () => {
    const event = await createEvent(3);
    const pending = await request(event, participants[0], { payload: teamFor(1) });
    assert.equal(pending.status, 201);
    assert.equal(pending.body.registration.status, "pending");

    // Pending team has not consumed capacity yet
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, null);

    const registrationId = pending.body.registration._id;
    assert.equal(await respondToInvitation(registrationId, "accept", "teammate-1@example.test"), "confirmed");
    const confirmed = await Registration.findById(registrationId);
    assert.equal(confirmed.status, "registered");
    assert.equal(confirmed.teamMembers.length, 2);
    assert.equal(confirmed.teamMembers[0].user.toString(), participants[0].id);

    // 2 seats occupied by confirmed team; 1 seat remains for solo
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 2);
    const soloFit = await request(event, participants[1]);
    assert.equal(soloFit.status, 201);
    assert.equal(soloFit.body.registration.status, "registered");
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 3);

    // Next participant is waitlisted
    const waitlisted = await request(event, participants[2]);
    assert.equal(waitlisted.status, 201);
    assert.equal(waitlisted.body.registration.status, "waitlisted");
  });

  test("cancellation releases seats and re-registration reuses the same record", async () => {
    const event = await createEvent(2);
    const pending = await request(event, participants[0], { payload: teamFor(2) });
    assert.equal(pending.status, 201);
    const registrationId = pending.body.registration._id;

    assert.equal((await request(event, participants[0], { method: "DELETE" })).status, 200);
    assert.equal((await Registration.findById(registrationId)).status, "cancelled");
    assert.equal(await respondToInvitation(registrationId, "accept", "teammate-2@example.test"), "error");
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
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 2);
  });

  test("declining an invitation cancels the team and allows another team with distinct email", async () => {
    const event = await createEvent(2);
    const pending = await request(event, participants[0], { payload: teamFor(3) });
    assert.equal(pending.status, 201);
    const registrationId = pending.body.registration._id;

    assert.equal(await respondToInvitation(registrationId, "decline", "teammate-3@example.test"), "declined");
    assert.equal((await Registration.findById(registrationId)).status, "cancelled");
    assert.equal((await request(event, participants[1], { payload: teamFor(4), instance: 1 })).status, 201);
  });

  test("concurrent requests to two backend processes cannot overbook shared capacity", async () => {
    const event = await createEvent(2);
    const results = await Promise.all(
      participants.slice(0, 4).map((participant, index) =>
        request(event, participant, { payload: solo, instance: index % baseUrls.length })
      )
    );

    assert.ok(results.every(({ status }) => status === 201), JSON.stringify(results));
    const registered = results.filter(({ body }) => body.registration.status === "registered");
    const waitlisted = results.filter(({ body }) => body.registration.status === "waitlisted");
    assert.equal(registered.length, 2);
    assert.equal(waitlisted.length, 2);

    const updatedEvent = await Event.findById(event._id);
    assert.equal(updatedEvent.registeredParticipantCount, 2);
  });

  test("cancelling a registered solo registration decreases occupied seats and promotes waitlisted participant", async () => {
    const event = await createEvent(1);
    const first = await request(event, participants[0]);
    assert.equal(first.status, 201);
    assert.equal(first.body.registration.status, "registered");
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 1);

    const second = await request(event, participants[1]);
    assert.equal(second.status, 201);
    assert.equal(second.body.registration.status, "waitlisted");

    // Cancel first registered solo -> promotes second from waitlisted to an offer
    assert.equal((await request(event, participants[0], { method: "DELETE" })).status, 200);
    assert.equal((await Registration.findById(first.body.registration._id)).status, "cancelled");
    assert.equal((await Registration.findById(second.body.registration._id)).status, "offered");
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 1);

    // Cancel remaining solo with empty waitlist -> occupied seats drop to 0
    assert.equal((await request(event, participants[1], { method: "DELETE" })).status, 200);
    assert.equal((await Registration.findById(second.body.registration._id)).status, "cancelled");
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 0);
  });

  test("cancelling a confirmed team registration releases all team seats and promotes waitlisted participant", async () => {
    const event = await createEvent(2);
    const pending = await request(event, participants[0], { payload: teamFor(5) });
    assert.equal(pending.status, 201);
    const teamRegId = pending.body.registration._id;

    assert.equal(await respondToInvitation(teamRegId, "accept", "teammate-5@example.test"), "confirmed");
    assert.equal((await Registration.findById(teamRegId)).status, "registered");
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 2);

    const soloOverflow = await request(event, participants[1]);
    assert.equal(soloOverflow.status, 201);
    assert.equal(soloOverflow.body.registration.status, "waitlisted");

    // Cancel confirmed 2-person team -> releases 2 seats, promotes 1 waitlisted solo -> 1 seat occupied
    assert.equal((await request(event, participants[0], { method: "DELETE" })).status, 200);
    assert.equal((await Registration.findById(teamRegId)).status, "cancelled");
    assert.equal((await Registration.findById(soloOverflow.body.registration._id)).status, "offered");
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 1);
  });

  // Issue #172: a pending invitation must not complete a registration after the event closes.
  for (const { label, close, index } of [
    { label: "the event is cancelled", close: { status: "cancelled" }, index: 7 },
    { label: "registrationEnd has passed", close: { registrationEnd: new Date(Date.now() - 60 * 1000) }, index: 8 },
  ]) {
    test(`accepting a pending invitation after ${label} neither registers nor waitlists the team`, async () => {
      const event = await createEvent(2);
      const pending = await request(event, participants[0], { payload: teamFor(index) });
      assert.equal(pending.status, 201);
      assert.equal(pending.body.registration.status, "pending");
      const registrationId = pending.body.registration._id;

      // Bypass schema validators so the window can close after registration opened.
      await Event.collection.updateOne({ _id: event._id }, { $set: close });

      const params = new URLSearchParams({ email: `teammate-${index}@example.test`, action: "accept" });
      const response = await fetch(`${baseUrls[0]}/invitation/${registrationId}/respond?${params}`, {
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      const location = new URL(response.headers.get("location"));
      assert.equal(location.searchParams.get("status"), "error");
      assert.match(location.searchParams.get("message"), /This invitation can no longer be accepted\./);

      const registration = await Registration.findById(registrationId);
      assert.equal(registration.status, "pending");
      assert.equal(registration.teamMembers[1].status, "pending");
      assert.equal((await Event.findById(event._id)).registeredParticipantCount, null);
    });
  }
});
