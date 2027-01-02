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
  let offset = 0;
  let max = Infinity;
  const query = {
    select: () => query,
    populate: () => query,
    sort: () => query,
    skip: (value) => { offset = value; return query; },
    limit: (value) => { max = value; return query; },
    lean: () => Promise.resolve(Array.isArray(result) ? result.slice(offset, offset + max) : result),
    then: (resolve, reject) => Promise.resolve(Array.isArray(result) ? result.slice(offset, offset + max) : result).then(resolve, reject),
    catch: (reject) => Promise.resolve(Array.isArray(result) ? result.slice(offset, offset + max) : result).catch(reject),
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

  let registrations;
  let registrationFindFilters = [];

  const originals = {
    userFindById: User.findById,
    eventFindById: Event.findById,
    registrationFindOne: Registration.findOne,
    registrationFind: Registration.find,
    userFind: User.find,
    teamRequestFindOne: TeamRequest.findOne,
    teamRequestFind: TeamRequest.find,
    teamRequestDistinct: TeamRequest.distinct,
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

  const registrationMatches = (reg, filter) =>
    idOf(filter.event) === event._id && reg.status === filter.status &&
    (!filter.$or || filter.$or.some((clause) => {
      if (clause.participant) return clause.participant.$in.includes(reg.participant);
      const memberFilter = clause.teamMembers.$elemMatch;
      return reg.teamMembers.some((member) =>
        member.status === memberFilter.status &&
        (memberFilter.user === null
          ? member.user == null && memberFilter.email.$in.includes(member.email)
          : memberFilter.user.$in.includes(member.user))
      );
    }));

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "matching-test-jwt-secret-at-least-32-characters";

    User.findById = (id) => makeQuery(users[idOf(id)] || null);
    Event.findById = (id) =>
      makeQuery(idOf(id) === event._id ? event : null);
    Registration.findOne = (filter) =>
      makeQuery(registrations.find((reg) => registrationMatches(reg, filter)) || null);
    Registration.find = (filter) => {
      registrationFindFilters.push(filter);
      return makeQuery(registrations.filter((reg) => registrationMatches(reg, filter)));
    };
    User.find = (filter) => makeQuery(
      Object.values(users).filter((user) =>
        filter.email?.$in?.includes(user.email) ||
        filter._id?.$in?.some((id) => idOf(id) === user._id)
      )
    );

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
        if (filter.participant?.$in && !filter.participant.$in.some((id) => idOf(request.participant) === idOf(id))) return false;
        for (const field of ["skills", "lookingFor", "preferredTrack"]) {
          const expected = filter[field];
          if (!expected) continue;
          const values = Array.isArray(request[field]) ? request[field] : [request[field]];
          const regex = new RegExp(expected.$regex, expected.$options);
          if (!values.some((value) => regex.test(value || ""))) return false;
        }
        if (filter.experience && request.experience !== filter.experience) return false;
        return true;
      });
      return makeQuery(rows);
    };
    TeamRequest.countDocuments = async (filter) => TeamRequest.find(filter).then((rows) => rows.length);
    TeamRequest.distinct = async (field, filter) => {
      const rows = await TeamRequest.find(filter);
      return [...new Set(rows.map((row) => idOf(row[field])))];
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
    registrationFindFilters = [];
    registrations = ["user-one", "user-two"].map((participant) => ({
      participant, status: "registered", teamMembers: [],
    }));
  });

  after(async () => {
    User.findById = originals.userFindById;
    Event.findById = originals.eventFindById;
    Registration.findOne = originals.registrationFindOne;
    Registration.find = originals.registrationFind;
    User.find = originals.userFind;
    TeamRequest.findOne = originals.teamRequestFindOne;
    TeamRequest.find = originals.teamRequestFind;
    TeamRequest.distinct = originals.teamRequestDistinct;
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

  test("excludes cancelled seekers from the list and AI matching before provider calls", async () => {
    for (const id of ["user-one", "user-two"]) {
      createTeamRequest({ event: event._id, participant: users[id], status: "seeking" });
    }
    registrations[1].status = "cancelled";

    const seekers = await fetch(`${baseUrl}/api/matching/event/event-1/seekers`, {
      headers: headersFor("user-one"),
    });
    assert.equal(seekers.status, 200);
    assert.deepEqual((await seekers.json()).seekers.map((row) => row.participant._id), ["user-one"]);

    const suggestions = await fetch(`${baseUrl}/api/matching/event/event-1/ai-suggest`, {
      method: "POST", headers: headersFor("user-one"), body: "{}",
    });
    assert.equal(suggestions.status, 200);
    assert.deepEqual((await suggestions.json()).suggestions, []);
    assert.equal(aiCalls, 0);

    const cancelledCaller = await fetch(`${baseUrl}/api/matching/event/event-1/ai-suggest`, {
      method: "POST", headers: headersFor("user-two"), body: "{}",
    });
    assert.equal(cancelledCaller.status, 403);
    assert.equal(aiCalls, 0);
  });

  test("paginates eligible seekers, excludes unregistered seekers, and applies profile filters", async () => {
    const profiles = [
      { participant: "user-one", skills: ["React"], lookingFor: ["Backend"], experience: "advanced", preferredTrack: "Web" },
      { participant: "user-two", skills: ["Python"], lookingFor: ["Design"], experience: "beginner", preferredTrack: "AI" },
      { participant: "user-one", skills: ["React"], lookingFor: ["Backend"], experience: "advanced", preferredTrack: "Web" },
      { participant: "user-two", skills: ["Node.js"], lookingFor: ["Backend"], experience: "advanced", preferredTrack: "Web" },
      { participant: "user-one", skills: ["Go"], lookingFor: ["Backend"], experience: "advanced", preferredTrack: "Web" },
      { participant: "user-outsider", skills: ["React"], lookingFor: ["Backend"], experience: "advanced", preferredTrack: "Web" },
    ];
    for (const profile of profiles) {
      const row = createTeamRequest({ event: event._id, status: "seeking", ...profile });
      row.participant = users[profile.participant];
    }

    const firstResponse = await fetch(`${baseUrl}/api/matching/event/event-1/seekers?page=1&limit=2`, {
      headers: headersFor("user-one"),
    });
    const first = await firstResponse.json();
    assert.equal(firstResponse.status, 200);
    assert.equal(first.count, 2);
    assert.equal(first.pagination.total, 5);
    assert.equal(first.pagination.hasMore, true);
    assert.equal(first.pagination.page, 1);

    const secondResponse = await fetch(`${baseUrl}/api/matching/event/event-1/seekers?page=2&limit=2`, {
      headers: headersFor("user-one"),
    });
    const second = await secondResponse.json();
    assert.equal(second.count, 2);
    assert.equal(second.pagination.hasMore, true);
    assert.ok([...first.seekers, ...second.seekers].every((row) => row.participant._id !== "user-outsider"));

    const filteredResponse = await fetch(
      `${baseUrl}/api/matching/event/event-1/seekers?skill=React&lookingFor=Backend&experience=advanced&preferredTrack=Web`,
      { headers: headersFor("user-one") }
    );
    const filtered = await filteredResponse.json();
    assert.equal(filteredResponse.status, 200);
    assert.equal(filtered.pagination.total, 2);
    assert.ok(filtered.seekers.every((row) => row.skills.includes("React")));

    const filteredSecondPageResponse = await fetch(
      `${baseUrl}/api/matching/event/event-1/seekers?page=2&limit=1&skill=React&lookingFor=Backend&experience=advanced&preferredTrack=Web`,
      { headers: headersFor("user-one") }
    );
    const filteredSecondPage = await filteredSecondPageResponse.json();
    assert.equal(filteredSecondPageResponse.status, 200);
    assert.equal(filteredSecondPage.count, 1);
    assert.equal(filteredSecondPage.pagination.total, 2);
    assert.equal(filteredSecondPage.pagination.hasMore, false);
    assert.ok(filteredSecondPage.seekers.every((row) => row.skills.includes("React")));

    const cappedResponse = await fetch(`${baseUrl}/api/matching/event/event-1/seekers?limit=500`, {
      headers: headersFor("user-one"),
    });
    const capped = await cappedResponse.json();
    assert.equal(capped.pagination.limit, 50);
    assert.equal(capped.count, 5);

    // Eligibility must be checked only for seekers, not by loading every
    // registration for the event: each registration query is scoped with
    // an $or over the seeker ids/emails.
    assert.ok(registrationFindFilters.length > 0);
    for (const filter of registrationFindFilters) {
      assert.ok(Array.isArray(filter.$or), "registration lookup must be scoped to seekers");
      const scopedIds = filter.$or.flatMap((clause) =>
        clause.participant?.$in || clause.teamMembers?.$elemMatch?.user?.$in || []
      );
      assert.ok(scopedIds.length > 0);
      assert.ok(scopedIds.every((id) => ["user-one", "user-two", "user-outsider"].includes(idOf(id))));
    }
  });

  test("rejects unsupported experience filters and invalid page values", async () => {
    const invalidExperience = await fetch(
      `${baseUrl}/api/matching/event/event-1/seekers?experience=wizard`,
      { headers: headersFor("user-one") }
    );
    assert.equal(invalidExperience.status, 400);

    const invalidPage = await fetch(
      `${baseUrl}/api/matching/event/event-1/seekers?page=0`,
      { headers: headersFor("user-one") }
    );
    assert.equal(invalidPage.status, 400);

    for (const hugePage of ["9007199254740993", "99999999999999999999999999"]) {
      const response = await fetch(
        `${baseUrl}/api/matching/event/event-1/seekers?page=${hugePage}`,
        { headers: headersFor("user-one") }
      );
      assert.equal(response.status, 400, `page=${hugePage} must be rejected`);
    }
  });

  test("accepts linked and legacy team membership only after the specific invitation is accepted", async () => {
    registrations.pop();
    const member = { user: null, email: users["user-two"].email, status: "pending" };
    registrations[0].teamMembers = [
      member,
      { user: "user-one", email: users["user-one"].email, status: "accepted" },
    ];

    const create = () => fetch(`${baseUrl}/api/matching/event/event-1`, {
      method: "POST", headers: headersFor("user-two"), body: "{}",
    });
    assert.equal((await create()).status, 403);
    member.status = "accepted";
    assert.equal((await create()).status, 200);
    teamRequests[0].participant = users["user-two"];
    const list = () => fetch(`${baseUrl}/api/matching/event/event-1/seekers`, {
      headers: headersFor("user-one"),
    }).then((response) => response.json());
    assert.equal((await list()).count, 1);
    member.user = "user-two";
    member.email = "old@example.test";
    assert.equal((await list()).count, 1);
    registrations[0].status = "cancelled";
    assert.equal((await list()).count, 0);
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

  async function requestAiSuggestionsWith(aiContent) {
    createTeamRequest({
      _id: "team-request-1",
      event: event._id,
      participant: "user-one",
      skills: ["React"],
      lookingFor: ["Node.js"],
      status: "seeking",
    });
    const candidate = createTeamRequest({
      _id: "team-request-2",
      event: event._id,
      participant: "user-two",
      skills: ["Node.js"],
      lookingFor: ["React"],
      status: "seeking",
    });
    candidate.participant = users["user-two"];

    const stubbedCreate = openRouterClient.chat.completions.create;
    openRouterClient.chat.completions.create = async () => {
      aiCalls += 1;
      return { choices: [{ message: { content: aiContent } }] };
    };

    try {
      const response = await fetch(
        `${baseUrl}/api/matching/event/event-1/ai-suggest`,
        {
          method: "POST",
          headers: headersFor("user-one"),
          body: JSON.stringify({}),
        }
      );
      return { response, body: await response.json() };
    } finally {
      openRouterClient.chat.completions.create = stubbedCreate;
    }
  }

  test("filters unknown, duplicate and invalid AI matches before responding", async () => {
    const { response, body } = await requestAiSuggestionsWith(
      JSON.stringify({
        rankedMatches: [
          { id: "unknown-request", compatibilityScore: 99, reason: "Not a supplied candidate." },
          { id: "team-request-2", compatibilityScore: 250, reason: "Out of range score." },
          { id: "team-request-2", compatibilityScore: 88, reason: "Strong backend overlap.", participant: { name: "Spoofed" } },
          { id: "team-request-2", compatibilityScore: 70, reason: "Duplicate entry." },
        ],
        overallAdvice: "Agree on a stack early.",
      })
    );

    assert.equal(response.status, 200);
    assert.equal(aiCalls, 1);
    assert.equal(body.suggestions.length, 1);
    assert.equal(body.suggestions[0].id, "team-request-2");
    assert.equal(body.suggestions[0].compatibilityScore, 88);
    assert.equal(body.suggestions[0].reason, "Strong backend overlap.");
    assert.equal(body.suggestions[0].participant._id, "user-two");
    assert.equal(body.suggestions[0].participant.name, "Participant Two");
    assert.ok(body.suggestions.every((s) => s.participant !== null));
    assert.equal(body.overallAdvice, "Agree on a stack early.");
  });

  test("returns 502 when the AI response is malformed", async () => {
    for (const content of ["not json", JSON.stringify({ rankedMatches: "team-request-2" })]) {
      teamRequests = [];
      const { response, body } = await requestAiSuggestionsWith(content);

      assert.equal(response.status, 502);
      assert.equal(body.success, false);
      assert.match(body.message, /invalid matching response/i);
    }
  });

  test("returns bounded metadata when AI suggestions succeed", async () => {
    const { response, body } = await requestAiSuggestionsWith(
      JSON.stringify({
        rankedMatches: [
          { id: "team-request-2", compatibilityScore: 88, reason: "Strong backend overlap." },
        ],
        overallAdvice: "Agree on a stack early.",
      })
    );
    assert.equal(response.status, 200);
    assert.equal(body.bounded, false);
    assert.equal(body.evaluatedCount, 1);
    assert.equal(body.eligibleCount, 1);
  });

  test("returns 502 when the provider reports a context-limit error", async () => {
    createTeamRequest({
      _id: "team-request-1",
      event: event._id,
      participant: "user-one",
      skills: ["React"],
      lookingFor: ["Node.js"],
      status: "seeking",
    });
    const candidate = createTeamRequest({
      _id: "team-request-2",
      event: event._id,
      participant: "user-two",
      skills: ["Node.js"],
      lookingFor: ["React"],
      status: "seeking",
    });
    candidate.participant = users["user-two"];

    const stubbedCreate = openRouterClient.chat.completions.create;
    openRouterClient.chat.completions.create = async () => {
      aiCalls += 1;
      throw new Error("This model's maximum context length is 8192 tokens");
    };

    try {
      const response = await fetch(
        `${baseUrl}/api/matching/event/event-1/ai-suggest`,
        {
          method: "POST",
          headers: headersFor("user-one"),
          body: JSON.stringify({}),
        }
      );
      const body = await response.json();
      assert.equal(response.status, 502);
      assert.match(body.message, /context limit/i);
      assert.equal(aiCalls, 1);
    } finally {
      openRouterClient.chat.completions.create = stubbedCreate;
    }
  });
});
