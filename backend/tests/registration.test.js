process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const User = require("../models/User");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const TeamRequest = require("../models/TeamRequest");
const emailService = require("../utils/emailService");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result, onPopulate) {
  const query = {
    select: () => query,
    populate: (path) => {
      if (onPopulate) onPopulate(path, result);
      return query;
    },
    sort: () => query,
    session: () => query,
    lean: () => Promise.resolve(result),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return query;
}

function idOf(value) {
  return value && typeof value === "object" ? (value._id || value).toString() : value?.toString();
}

describe("Registration lifecycle integration tests", () => {
  let server;
  let baseUrl;
  let registrations = [];
  let nextRegistrationId = 1;
  let teamRequests = [];
  const transactionSession = {
    withTransaction: async (callback) => callback(),
    endSession: async () => {},
  };
  const emailCalls = {
    registration: [],
    invitation: [],
    decline: [],
  };

  const users = {
    "user-lead": {
      _id: "user-lead",
      id: "user-lead",
      name: "Team Lead",
      email: "lead@example.test",
      role: "participant",
      isVerified: true,
    },
    "user-member": {
      _id: "user-member",
      id: "user-member",
      name: "Team Member",
      email: "member@example.test",
      role: "participant",
      isVerified: true,
    },
    "user-organizer": {
      _id: "user-organizer",
      id: "user-organizer",
      name: "Event Organizer",
      email: "organizer@example.test",
      role: "organizer",
      isVerified: true,
    },
  };

  const event = {
    _id: "event-1",
    title: "Test Hackathon",
    organizer: "user-organizer",
    status: "published",
    allowSolo: true,
    allowTeam: true,
    minTeamSize: 2,
    maxTeamSize: 4,
    maxParticipants: null,
    registrationStart: null,
    registrationEnd: null,
    save: async function () {
      return this;
    },
  };

  const originals = {
    userFindById: User.findById,
    userFindOne: User.findOne,
    userFind: User.find,
    teamRequestUpdateMany: TeamRequest.updateMany,
    eventFindById: Event.findById,
    eventUpdateOne: Event.updateOne,
    eventFindOneAndUpdate: Event.findOneAndUpdate,
    mongooseStartSession: mongoose.startSession,
    registrationFindOne: Registration.findOne,
    registrationFindById: Registration.findById,
    registrationCreate: Registration.create,
    registrationCountDocuments: Registration.countDocuments,
    registrationFind: Registration.find,
    registrationExists: Registration.exists,
    registrationFindOneAndUpdate: Registration.findOneAndUpdate,
    sendRegistrationConfirmationEmail: emailService.sendRegistrationConfirmationEmail,
    sendTeamInvitationEmail: emailService.sendTeamInvitationEmail,
    sendDeclineNotificationEmail: emailService.sendDeclineNotificationEmail,
  };

  const signToken = (userId) =>
    jwt.sign({ id: userId }, process.env.JWT_SECRET, { expiresIn: "1h" });

  const headersFor = (userId) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${signToken(userId)}`,
  });

  const createRegistrationDocument = (payload) => {
    const document = {
      _id: `registration-${nextRegistrationId++}`,
      ...payload,
      teamMembers: payload.teamMembers || [],
      save: async function () {
        const index = registrations.findIndex((item) => item._id === this._id);
        if (index === -1) registrations.push(this);
        else registrations[index] = this;
        return this;
      },
    };
    registrations.push(document);
    return document;
  };

  const findRegistration = (filter) =>
    registrations.find((registration) => {
      if (filter.event && idOf(registration.event) !== idOf(filter.event)) return false;
      if (filter.participant && idOf(registration.participant) !== idOf(filter.participant)) return false;
      if (filter.status && !(filter.status.$in ? filter.status.$in.includes(registration.status) : registration.status === filter.status)) return false;

      if (filter.$or) {
        const matchesAny = filter.$or.some((clause) => {
          if (clause.participant) {
            return idOf(registration.participant) === idOf(clause.participant);
          }
          if (clause["teamMembers.email"]) {
            return registration.teamMembers.some(
              (member) => member.email.toLowerCase() === clause["teamMembers.email"].toLowerCase()
            );
          }
          return false;
        });
        if (!matchesAny) return false;
      }

      return true;
    }) || null;

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "registration-test-jwt-secret-at-least-32-characters";

    User.findById = (id) => makeQuery(users[idOf(id)] || null);
    User.findOne = (filter) => makeQuery(
      Object.values(users).find(
        (user) => user.email.toLowerCase() === filter.email?.toLowerCase()
      ) || null
    );

    User.find = (filter) => makeQuery(Object.values(users).filter((user) =>
      filter.$or.some((clause) => clause._id?.$in.includes(user._id) || clause.email?.$in.includes(user.email))
    ));
    TeamRequest.updateMany = async (filter, update, options) => {
      assert.equal(options.session, transactionSession);
      for (const row of teamRequests) {
        if (idOf(row.event) === idOf(filter.event) && filter.participant.$in.includes(row.participant)
          && row.status === filter.status) Object.assign(row, update.$set);
      }
    };

    mongoose.startSession = async () => transactionSession;

    Event.findById = (id) =>
      makeQuery(idOf(id) === event._id ? event : null);
    Event.updateOne = async () => ({ acknowledged: true, modifiedCount: 1 });
    Event.findOneAndUpdate = async (_filter, update) => {
      Object.assign(event, update.$set || {});
      for (const [key, increment] of Object.entries(update.$inc || {})) {
        event[key] = (event[key] || 0) + increment;
      }
      return event;
    };

    Registration.findOne = (filter) => makeQuery(findRegistration(filter));
    Registration.find = (filter) => makeQuery(registrations.filter((registration) =>
      idOf(registration.event) === idOf(filter.event) && (filter.status?.$in ? filter.status.$in.includes(registration.status) : registration.status === filter.status)
    ));
    Registration.exists = (filter) => makeQuery(
      registrations.some((registration) =>
        idOf(registration.event) === idOf(filter.event) && (filter.status?.$in ? filter.status.$in.includes(registration.status) : registration.status === filter.status)
      ) ? { _id: "existing" } : null
    );
    Registration.findOneAndUpdate = async (filter, update) => {
      const registration = registrations.find((item) =>
        item._id === idOf(filter._id) && item.status === filter.status
      );
      if (!registration) return null;
      Object.assign(registration, update.$set || {});
      return registration;
    };
    Registration.findById = (id) => {
      const document = registrations.find((item) => item._id === idOf(id)) || null;
      return makeQuery(document, (path, result) => {
        if (!result) return;
        if (path === "event" && typeof result.event === "string") {
          result.event = event;
        }
        if (path === "participant" && typeof result.participant === "string") {
          result.participant = users[result.participant] || result.participant;
        }
      });
    };
    Registration.countDocuments = async (filter) =>
      registrations.filter((item) =>
        idOf(item.event) === idOf(filter.event) && item.status === filter.status
      ).length;
    Registration.create = async (payload) => {
      const documents = Array.isArray(payload) ? payload : [payload];
      return documents.map((document) => createRegistrationDocument(document));
    };

    emailService.sendRegistrationConfirmationEmail = async (...args) => {
      emailCalls.registration.push(args);
    };
    emailService.sendTeamInvitationEmail = async (...args) => {
      emailCalls.invitation.push(args);
    };
    emailService.sendDeclineNotificationEmail = async (...args) => {
      emailCalls.decline.push(args);
    };

    const app = express();
    app.use(express.json());
    app.use("/api/registrations", require("../routes/registrations"));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    registrations = [];
    teamRequests = [];
    nextRegistrationId = 1;
    delete event.registeredParticipantCount;
    event.registrationRevision = 0;
    emailCalls.registration = [];
    emailCalls.invitation = [];
    emailCalls.decline = [];
  });

  after(async () => {
    User.findById = originals.userFindById;
    User.findOne = originals.userFindOne;
    User.find = originals.userFind;
    TeamRequest.updateMany = originals.teamRequestUpdateMany;
    Event.findById = originals.eventFindById;
    Event.updateOne = originals.eventUpdateOne;
    Event.findOneAndUpdate = originals.eventFindOneAndUpdate;
    mongoose.startSession = originals.mongooseStartSession;
    Registration.findOne = originals.registrationFindOne;
    Registration.findById = originals.registrationFindById;
    Registration.create = originals.registrationCreate;
    Registration.countDocuments = originals.registrationCountDocuments;
    Registration.find = originals.registrationFind;
    Registration.exists = originals.registrationExists;
    Registration.findOneAndUpdate = originals.registrationFindOneAndUpdate;
    emailService.sendRegistrationConfirmationEmail = originals.sendRegistrationConfirmationEmail;
    emailService.sendTeamInvitationEmail = originals.sendTeamInvitationEmail;
    emailService.sendDeclineNotificationEmail = originals.sendDeclineNotificationEmail;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("Registration model validates solo and team states and rejects invalid enums", () => {
    const validSolo = new Registration({
      event: "64b000000000000000000001",
      participant: "64b000000000000000000002",
      registrationType: "solo",
      status: "registered",
    });
    assert.equal(validSolo.validateSync(), undefined);

    const validTeam = new Registration({
      event: "64b000000000000000000001",
      participant: "64b000000000000000000002",
      registrationType: "team",
      teamName: "Builders",
      teamMembers: [
        {
          name: "Lead",
          email: "lead@example.test",
          status: "accepted",
        },
        {
          name: "Member",
          email: "member@example.test",
          status: "pending",
        },
      ],
      status: "pending",
    });
    assert.equal(validTeam.validateSync(), undefined);

    const invalid = new Registration({
      event: "64b000000000000000000001",
      participant: "64b000000000000000000002",
      registrationType: "duo",
      status: "unknown",
    });
    const validationError = invalid.validateSync();
    assert.ok(validationError);
    assert.ok(validationError.errors.registrationType);
    assert.ok(validationError.errors.status);
  });

  test("creates a solo registration and sends a confirmation email through the stub", async () => {
    const response = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({ registrationType: "solo" }),
    });
    const body = await response.json();

    assert.equal(response.status, 201);
    assert.equal(body.registration.registrationType, "solo");
    assert.equal(body.registration.status, "registered");
    assert.equal(registrations.length, 1);
    assert.equal(emailCalls.registration.length, 1);
    assert.deepEqual(emailCalls.registration[0], [
      "lead@example.test",
      "Team Lead",
      "Test Hackathon",
    ]);
  });

  test("creates a pending team registration and sends one invitation per teammate", async () => {
    const response = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({
        registrationType: "team",
        teamName: "Build Squad",
        teamMembers: [{ name: "Team Member", email: "MEMBER@example.test" }],
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 201);
    assert.equal(body.registration.status, "pending");
    assert.equal(body.registration.registrationType, "team");
    assert.equal(body.registration.teamName, "Build Squad");
    assert.deepEqual(
      body.registration.teamMembers.map((member) => member.status),
      ["accepted", "pending"]
    );
    assert.equal(body.registration.teamMembers[1].email, "member@example.test");
    assert.equal(emailCalls.invitation.length, 1);
    assert.match(emailCalls.invitation[0][4], /action=accept/);
    assert.match(emailCalls.invitation[0][5], /action=decline/);
    assert.equal(emailCalls.registration.length, 0);
  });

  test("rejects a duplicate active registration for the same participant and event", async () => {
    const first = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({ registrationType: "solo" }),
    });
    assert.equal(first.status, 201);

    const duplicate = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({ registrationType: "solo" }),
    });
    const body = await duplicate.json();

    assert.equal(duplicate.status, 400);
    assert.match(body.message, /already registered/i);
    assert.equal(registrations.length, 1);
    assert.equal(emailCalls.registration.length, 1);
  });

  test("accepts an invitation and confirms the registration after every teammate accepts", async () => {
    const created = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({
        registrationType: "team",
        teamName: "Accepted Team",
        teamMembers: [{ name: "Team Member", email: "member@example.test" }],
      }),
    });
    assert.equal(created.status, 201);
    const registration = registrations[0];

    const response = await fetch(
      `${baseUrl}/api/registrations/invitation/${registration._id}/respond?email=member%40example.test&action=accept`,
      { redirect: "manual" }
    );
    const updated = registrations[0];

    assert.equal(response.status, 302);
    assert.match(response.headers.get("location"), /status=confirmed/);
    assert.equal(updated.teamMembers[1].status, "accepted");
    assert.equal(updated.teamMembers[1].user, "user-member");
    assert.equal(updated.status, "registered");
    assert.equal(emailCalls.registration.length, 2);
  });

  async function createPendingTeamInvitation(teamName) {
    const created = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({
        registrationType: "team",
        teamName,
        teamMembers: [{ name: "Team Member", email: "member@example.test" }],
      }),
    });
    assert.equal(created.status, 201);
    return registrations[0];
  }

  // Issue #172: an invitation must not complete a registration after the event has closed.
  for (const { label, close, message } of [
    {
      label: "the event is cancelled",
      close: () => { event.status = "cancelled"; },
      message: /This invitation can no longer be accepted\. This event has been cancelled\./,
    },
    {
      label: "the registration window has ended",
      close: () => { event.registrationEnd = new Date(Date.now() - 60 * 1000); },
      message: /This invitation can no longer be accepted\. Registration period has concluded\./,
    },
    {
      label: "the event is no longer published",
      close: () => { event.status = "completed"; },
      message: /This invitation can no longer be accepted\. This event workspace is not accepting registrations\./,
    },
  ]) {
    test(`rejects accepting a pending invitation after ${label} without registering or waitlisting`, async () => {
      const registration = await createPendingTeamInvitation("Closed Team");
      const statusBefore = registration.status;
      const { status, registrationEnd } = event;
      try {
        close();
        const response = await fetch(
          `${baseUrl}/api/registrations/invitation/${registration._id}/respond?email=member%40example.test&action=accept`,
          { redirect: "manual" }
        );
        const location = new URL(response.headers.get("location"));

        assert.equal(response.status, 302);
        assert.equal(location.pathname, "/invitation-response");
        assert.equal(location.searchParams.get("status"), "error");
        assert.match(location.searchParams.get("message"), message);
        assert.equal(registrations[0].teamMembers[1].status, "pending");
        assert.equal(registrations[0].status, statusBefore);
        assert.notEqual(registrations[0].status, "registered");
        assert.notEqual(registrations[0].status, "waitlisted");
        assert.equal(event.registeredParticipantCount, undefined, "no seats are reserved");
        assert.equal(emailCalls.registration.length, 0);
      } finally {
        event.status = status;
        event.registrationEnd = registrationEnd;
      }
    });
  }

  test("still accepts a pending invitation while the registration window is open", async () => {
    const registration = await createPendingTeamInvitation("Open Team");
    const { registrationEnd } = event;
    try {
      event.registrationEnd = new Date(Date.now() + 60 * 60 * 1000);
      const response = await fetch(
        `${baseUrl}/api/registrations/invitation/${registration._id}/respond?email=member%40example.test&action=accept`,
        { redirect: "manual" }
      );

      assert.match(response.headers.get("location"), /status=confirmed/);
      assert.equal(registrations[0].status, "registered");
    } finally {
      event.registrationEnd = registrationEnd;
    }
  });

  test("new registrations for a cancelled event report the cancellation", async () => {
    const { status } = event;
    try {
      event.status = "cancelled";
      const response = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
        method: "POST",
        headers: headersFor("user-lead"),
        body: JSON.stringify({ registrationType: "solo" }),
      });
      const body = await response.json();

      assert.equal(response.status, 400);
      assert.equal(body.message, "This event has been cancelled.");
      assert.equal(registrations.length, 0);
    } finally {
      event.status = status;
    }
  });

  test("declining a team invitation cancels the registration and notifies leader and organizer", async () => {
    const created = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({
        registrationType: "team",
        teamName: "Declined Team",
        teamMembers: [{ name: "Team Member", email: "member@example.test" }],
      }),
    });
    assert.equal(created.status, 201);
    const registration = registrations[0];

    const response = await fetch(
      `${baseUrl}/api/registrations/invitation/${registration._id}/respond?email=member%40example.test&action=decline`,
      { redirect: "manual" }
    );

    assert.equal(response.status, 302);
    assert.match(response.headers.get("location"), /status=declined/);
    assert.equal(registration.teamMembers[1].status, "declined");
    assert.equal(registration.status, "cancelled");
    assert.equal(emailCalls.decline.length, 2);
  });

  test("withdraws leader and accepted teammate profiles atomically with cancellation, without reviving them on re-registration", async () => {
    createRegistrationDocument({
      event: event._id, participant: "user-lead", registrationType: "team", status: "registered",
      teamMembers: [
        { user: "user-lead", email: users["user-lead"].email, status: "accepted" },
        { user: null, email: users["user-member"].email, status: "accepted" },
      ],
    });
    teamRequests = [
      { event: event._id, participant: "user-lead", status: "seeking" },
      { event: event._id, participant: "user-member", status: "seeking" },
      { event: "other-event", participant: "user-member", status: "seeking" },
    ];

    const url = `${baseUrl}/api/registrations/event/event-1`;
    const cancelled = await fetch(url, { method: "DELETE", headers: headersFor("user-lead") });
    assert.equal(cancelled.status, 200);
    assert.deepEqual(teamRequests.map((row) => row.status), ["withdrawn", "withdrawn", "seeking"]);

    const registered = await fetch(url, {
      method: "POST", headers: headersFor("user-lead"), body: '{"registrationType":"solo"}',
    });
    assert.equal(registered.status, 201);
    assert.equal(registrations[0].status, "registered");
    assert.equal(teamRequests[0].status, "withdrawn");
  });

  test("cancels an existing registration and rejects cancellation when none exists", async () => {
    const created = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "POST",
      headers: headersFor("user-lead"),
      body: JSON.stringify({ registrationType: "solo" }),
    });
    assert.equal(created.status, 201);

    const cancelled = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "DELETE",
      headers: headersFor("user-lead"),
    });
    assert.equal(cancelled.status, 200);
    assert.equal(registrations[0].status, "cancelled");

    registrations = [];
    const missing = await fetch(`${baseUrl}/api/registrations/event/event-1`, {
      method: "DELETE",
      headers: headersFor("user-lead"),
    });
    assert.equal(missing.status, 404);
  });
});
