process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const TeamRequest = require("../models/TeamRequest");
const openRouterClient = require("../utils/openRouterClient");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result) {
  const query = {
    select: () => query,
    populate: () => query,
    sort: () => query,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return query;
}

function idOf(value) {
  return value && typeof value === "object"
    ? (value._id || value).toString()
    : value?.toString();
}

describe("Team matching integration tests", () => {
  let server;
  let baseUrl;
  let teamRequests = [];
  let nextRequestId = 1;
  let aiCalls = 0;

  const users = {
    "user-one": {
      _id: "user-one",
      name: "Participant One",
      email: "one@example.test",
      role: "participant",
      isVerified: true,
    },
    "user-two": {
      _id: "user-two",
      name: "Participant Two",
      email: "two@example.test",
      role: "participant",
      isVerified: true,
    },
    "user-outsider": {
      _id: "user-outsider",
      name: "Unregistered User",
      email: "outsider@example.test",
      role: "participant",
      isVerified: true,
    },
  };

  const event = {
    _id: "event-1",
    title: "Matching Hackathon",
  };

  let registeredParticipants = new Set(["user-one", "user-two"]);

  const originals = {
    userFindById: User.findById,
    eventFindById: Event.findById,
    registrationFindOne: Registration.findOne,
    teamRequestFindOne: TeamRequest.findOne,
    teamRequestFind: TeamRequest.find,
    teamRequestFindById: TeamRequest.findById,
    teamRequestFindOneAndUpdate: TeamRequest.findOneAndUpdate,
    aiCreate: openRouterClient.chat.completions.create,
  };

  const signToken = (id) =>
    jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });

  const headersFor = (id) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${signToken(id)}`,
  });

  const createTeamRequest = (payload) => {
    const document = {
      _id: `team-request-${nextRequestId++}`,
      ...payload,
      save: async function () {
        const index = teamRequests.findIndex((item) => item._id === this._id);
        if (index === -1) teamRequests.push(this);
        else teamRequests[index] = this;
        return this;
      },
    };
    teamRequests.push(document);
    return document;
  };

  const matchRegistration = (filter) => {
    const eventMatches = idOf(filter.event) === event._id;
    if (!eventMatches || filter.status !== "registered") return false;

    if (filter.participant) {
      return registeredParticipants.has(idOf(filter.participant));
    }

    if (filter.$or) {
      return filter.$or.some((clause) => {
        if (clause.participant) {
          return registeredParticipants.has(idOf(clause.participant));
        }
        if (clause["teamMembers.email"]) {
          return Array.from(registeredParticipants).some(
            (userId) =>
              users[userId]?.email.toLowerCase() ===
              clause["teamMembers.email"].toLowerCase()
          );
        }
        return false;
      });
    }
    return false;
  };

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "matching-test-jwt-secret-at-least-32-characters";

    User.findById = (id) => makeQuery(users[idOf(id)] || null);
    Event.findById = (id) =>
      makeQuery(idOf(id) === event._id ? event : null);
    Registration.findOne = (filter) =>
      makeQuery(matchRegistration(filter) ? { _id: "registration-1" } : null);

    TeamRequest.findOne = (filter) => {
      const found = teamRequests.find((request) => {
        if (filter.event && idOf(request.event) !== idOf(filter.event)) return false;
        if (filter.participant && idOf(request.participant) !== idOf(filter.participant)) return false;
        if (filter.status && request.status !== filter.status) return false;
        return true;
      }) || null;
      return makeQuery(found);
    };

    TeamRequest.find = (filter) => {
      const rows = teamRequests.filter((request) => {
        if (filter.event && idOf(request.event) !== idOf(filter.event)) return false;
        if (filter.status && request.status !== filter.status) return false;
        if (filter.participant?.$ne && idOf(request.participant) === idOf(filter.participant.$ne)) {
          return false;
        }
        return true;
      });
      return makeQuery(rows);
    };

    TeamRequest.findById = (id) =>
      makeQuery(teamRequests.find((request) => request._id === idOf(id)) || null);

    TeamRequest.findOneAndUpdate = async (filter, update) => {
      let request = teamRequests.find(
        (item) =>
          idOf(item.event) === idOf(filter.event) &&
          idOf(item.participant) === idOf(filter.participant)
      );

      if (!request) {
        request = createTeamRequest({
          event: filter.event,
          participant: filter.participant,
          skills: [],
          lookingFor: [],
          experience: "intermediate",
          bio: "",
          preferredTrack: "",
          status: "seeking",
          matchedWith: null,
        });
      }

      Object.assign(request, update);
      return request;
    };

    openRouterClient.chat.completions.create = async () => {
      aiCalls += 1;
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                rankedMatches: [
                  {
                    id: "team-request-2",
                    compatibilityScore: 94,
                    reason: "The candidate has the backend skills you are seeking.",
                  },
                ],
                overallAdvice: "Discuss availability and project expectations first.",
              }),
            },
          },
        ],
      };
    };

    const app = express();
    app.use(express.json());
    app.use("/api/matching", require("../routes/matching"));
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
    teamRequests = [];
    nextRequestId = 1;
    aiCalls = 0;
    registeredParticipants = new Set(["user-one", "user-two"]);
  });

  after(async () => {
    User.findById = originals.userFindById;
    Event.findById = originals.eventFindById;
    Registration.findOne = originals.registrationFindOne;
    TeamRequest.findOne = originals.teamRequestFindOne;
    TeamRequest.find = originals.teamRequestFind;
    TeamRequest.findById = originals.teamRequestFindById;
    TeamRequest.findOneAndUpdate = originals.teamRequestFindOneAndUpdate;
    openRouterClient.chat.completions.create = originals.aiCreate;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("TeamRequest model validates defaults and rejects invalid lifecycle values", () => {
    const valid = new TeamRequest({
      event: "64b000000000000000000001",
      participant: "64b000000000000000000002",
      skills: ["Node.js", "MongoDB"],
      lookingFor: ["Frontend"],
      bio: "Interested in building a collaborative project.",
    });
    assert.equal(valid.validateSync(), undefined);
    assert.equal(valid.experience, "intermediate");
    assert.equal(valid.status, "seeking");

    const invalid = new TeamRequest({
      event: "64b000000000000000000001",
      participant: "64b000000000000000000002",
      experience: "wizard",
      status: "available",
      bio: "x".repeat(501),
    });
    const validationError = invalid.validateSync();
    assert.ok(validationError);
    assert.ok(validationError.errors.experience);
    assert.ok(validationError.errors.status);
    assert.ok(validationError.errors.bio);
  });

  test("creates a team-seeking profile for a registered participant", async () => {
    const response = await fetch(`${baseUrl}/api/matching/event/event-1`, {
      method: "POST",
      headers: headersFor("user-one"),
      body: JSON.stringify({
        skills: ["React", "TypeScript"],
        lookingFor: ["Node.js", "DevOps"],
        experience: "advanced",
        bio: "Frontend engineer looking for backend collaborators.",
        preferredTrack: "Web Development",
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.teamRequest.status, "seeking");
    assert.deepEqual(body.teamRequest.skills, ["React", "TypeScript"]);
    assert.deepEqual(body.teamRequest.lookingFor, ["Node.js", "DevOps"]);
    assert.equal(body.teamRequest.experience, "advanced");
    assert.equal(teamRequests.length, 1);
  });

  test("updates an existing team-seeking profile instead of creating a duplicate", async () => {
    const createResponse = await fetch(`${baseUrl}/api/matching/event/event-1`, {
      method: "POST",
      headers: headersFor("user-one"),
      body: JSON.stringify({ skills: ["Python"], lookingFor: ["Design"] }),
    });
    assert.equal(createResponse.status, 200);

    const updateResponse = await fetch(`${baseUrl}/api/matching/event/event-1`, {
      method: "POST",
      headers: headersFor("user-one"),
      body: JSON.stringify({
        skills: ["Python", "FastAPI"],
        lookingFor: ["UI/UX"],
        experience: "expert",
      }),
    });
    const body = await updateResponse.json();

    assert.equal(updateResponse.status, 200);
    assert.equal(teamRequests.length, 1);
    assert.deepEqual(body.teamRequest.skills, ["Python", "FastAPI"]);
    assert.deepEqual(body.teamRequest.lookingFor, ["UI/UX"]);
    assert.equal(body.teamRequest.experience, "expert");
  });

  test("requires an active registration before creating a team-seeking profile", async () => {
    registeredParticipants.delete("user-outsider");

    const response = await fetch(`${baseUrl}/api/matching/event/event-1`, {
      method: "POST",
      headers: headersFor("user-outsider"),
      body: JSON.stringify({ skills: ["Python"] }),
    });
    const body = await response.json();

    assert.equal(response.status, 403);
    assert.match(body.message, /must be registered/i);
    assert.equal(teamRequests.length, 0);
  });

  test("returns the current participant's own request", async () => {
    createTeamRequest({
      event: event._id,
      participant: "user-one",
      skills: ["React"],
      lookingFor: ["API"],
      experience: "intermediate",
      status: "seeking",
    });

    const response = await fetch(
      `${baseUrl}/api/matching/event/event-1/my-request`,
      { headers: headersFor("user-one") }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.teamRequest.participant, "user-one");
    assert.deepEqual(body.teamRequest.skills, ["React"]);
  });

  test("uses the mocked AI provider to rank compatible team requests", async () => {
    createTeamRequest({
      _id: "team-request-1",
      event: event._id,
      participant: "user-one",
      skills: ["React", "TypeScript"],
      lookingFor: ["Node.js"],
      experience: "advanced",
      bio: "Frontend engineer",
      preferredTrack: "Web",
      status: "seeking",
    });
    const candidate = createTeamRequest({
      _id: "team-request-2",
      event: event._id,
      participant: "user-two",
      skills: ["Node.js", "MongoDB"],
      lookingFor: ["Frontend"],
      experience: "intermediate",
      bio: "Backend engineer",
      preferredTrack: "Web",
      status: "seeking",
    });
    candidate.participant = users["user-two"];

    const response = await fetch(
      `${baseUrl}/api/matching/event/event-1/ai-suggest`,
      {
        method: "POST",
        headers: headersFor("user-one"),
        body: JSON.stringify({}),
      }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(aiCalls, 1, "the external AI call must be replaced by the test stub");
    assert.equal(body.suggestions.length, 1);
    assert.equal(body.suggestions[0].id, "team-request-2");
    assert.equal(body.suggestions[0].compatibilityScore, 94);
    assert.equal(body.suggestions[0].participant._id, "user-two");
    assert.equal(body.overallAdvice, "Discuss availability and project expectations first.");
  });

  test("withdraws a team request owned by the participant", async () => {
    const request = createTeamRequest({
      _id: "team-request-1",
      event: event._id,
      participant: "user-one",
      skills: ["Python"],
      lookingFor: ["Design"],
      status: "seeking",
    });

    const response = await fetch(
      `${baseUrl}/api/matching/${request._id}/withdraw`,
      {
        method: "PUT",
        headers: headersFor("user-one"),
      }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.teamRequest.status, "withdrawn");
    assert.equal(request.status, "withdrawn");
  });

  test("prevents another participant from withdrawing someone else's request", async () => {
    const request = createTeamRequest({
      _id: "team-request-1",
      event: event._id,
      participant: "user-one",
      status: "seeking",
    });

    const response = await fetch(
      `${baseUrl}/api/matching/${request._id}/withdraw`,
      {
        method: "PUT",
        headers: headersFor("user-two"),
      }
    );
    const body = await response.json();

    assert.equal(response.status, 403);
    assert.match(body.message, /not authorized/i);
    assert.equal(request.status, "seeking");
  });

  test("returns an empty AI suggestion list without calling the AI provider when no candidates exist", async () => {
    createTeamRequest({
      _id: "team-request-1",
      event: event._id,
      participant: "user-one",
      skills: ["React"],
      lookingFor: ["API"],
      status: "seeking",
    });

    const response = await fetch(
      `${baseUrl}/api/matching/event/event-1/ai-suggest`,
      {
        method: "POST",
        headers: headersFor("user-one"),
        body: JSON.stringify({}),
      }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.suggestions, []);
    assert.equal(aiCalls, 0);
  });
});
