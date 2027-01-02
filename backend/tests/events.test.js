const { test, describe } = require("node:test");
const assert = require("node:assert");
const { z } = require("zod");
const Event = require("../models/Event");
const EventAudit = require("../models/EventAudit");
const eventsRouter = require("../routes/events");

describe("Event Management & Validation Tests", () => {
  // Replicate Event validation schema
  const eventValidationSchema = z.object({
    title: z.string().min(3, "Title must be at least 3 characters long"),
    description: z.string().min(10, "Description must be at least 10 characters long"),
    category: z.enum(["hackathon", "seminar", "conference", "workshop", "competition", "other"]),
    eventType: z.enum(["virtual", "physical", "hybrid"]),
    location: z.string().optional().default(""),
    virtualLink: z.string().optional().default(""),
    registrationStart: z.string().nullable().optional(),
    registrationEnd: z.string().nullable().optional(),
    eventStart: z.string().min(1, "Event start date is required"),
    eventEnd: z.string().min(1, "Event end date is required"),
    submissionDeadline: z.string().nullable().optional(),
    maxParticipants: z.number().nullable().optional(),
    status: z.enum(["draft", "published", "ongoing", "completed", "cancelled"]).optional().default("draft"),
    visibility: z.enum(["public", "private"]).optional().default("public"),
  });

  test("Event schema accepts valid hackathon payload", () => {
    const validEvent = {
      title: "Global AI Hackathon 2026",
      description: "Build cutting-edge AI agents and full-stack applications.",
      category: "hackathon",
      eventType: "virtual",
      virtualLink: "https://meet.eventbuddy.com/ai2026",
      eventStart: "2026-12-01T09:00:00.000Z",
      eventEnd: "2026-12-03T18:00:00.000Z",
      maxParticipants: 500,
      status: "published",
    };

    const result = eventValidationSchema.safeParse(validEvent);
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.title, "Global AI Hackathon 2026");
  });

  test("Event schema rejects title shorter than 3 characters", () => {
    const invalidEvent = {
      title: "AI",
      description: "A very descriptive text for the hackathon event.",
      category: "hackathon",
      eventType: "virtual",
      eventStart: "2026-12-01T09:00:00.000Z",
      eventEnd: "2026-12-03T18:00:00.000Z",
    };

    const result = eventValidationSchema.safeParse(invalidEvent);
    assert.strictEqual(result.success, false);
    assert.ok(result.error.errors.some((e) => e.path.includes("title")));
  });

  test("Event schema rejects invalid category enum", () => {
    const invalidEvent = {
      title: "Tech Festival",
      description: "A very descriptive text for the hackathon event.",
      category: "invalid_category",
      eventType: "virtual",
      eventStart: "2026-12-01T09:00:00.000Z",
      eventEnd: "2026-12-03T18:00:00.000Z",
    };

    const result = eventValidationSchema.safeParse(invalidEvent);
    assert.strictEqual(result.success, false);
    assert.ok(result.error.errors.some((e) => e.path.includes("category")));
  });

});

describe("Event evaluation criteria route", () => {
  const updateRubric = eventsRouter.stack.find(
    ({ route }) => route?.path === "/:id/evaluation-criteria" && route.methods.put
  ).route.stack.at(-1).handle;

  async function submitRubric(t, criteria) {
    t.mock.method(EventAudit, "create", async (data) => data);
    const existingCriteria = [{ name: "Existing", description: "", weight: 100 }];
    const event = { _id: "event", organizer: "organizer", evaluationCriteria: existingCriteria, save: t.mock.fn(async () => {}) };
    t.mock.method(Event, "findById", async () => event);

    const result = {};
    const response = {
      status(code) {
        result.status = code;
        return this;
      },
      json(body) {
        result.body = body;
      },
    };
    const request = {
      params: { id: "event" },
      user: { role: "organizer", _id: "organizer" },
      body: { criteria },
    };
    await updateRubric(request, response, error => { result.error = error; });
    return { result, event, existingCriteria };
  }

  test("saves zero and decimal weights exactly as validated", async (t) => {
    const { result, event } = await submitRubric(t, [
      { name: " Optional ", weight: 0 },
      { name: "Execution", weight: "35.5", description: " Implementation " },
      { name: "Impact", weight: 64.5 },
    ]);
    assert.strictEqual(result.status, 200);
    const expected = [
      { name: "Optional", description: "", weight: 0 },
      { name: "Execution", description: "Implementation", weight: 35.5 },
      { name: "Impact", description: "", weight: 64.5 },
    ];
    assert.deepStrictEqual(event.evaluationCriteria, expected);
    assert.deepStrictEqual(result.body.evaluationCriteria, expected);
    assert.strictEqual(event.save.mock.callCount(), 1);
  });

  for (const [label, criterion] of [
    ["missing weight", { name: "Optional" }],
    ["blank weight", { name: "Optional", weight: " " }],
    ["negative weight", { name: "Optional", weight: -1 }],
    ["weight above 100", { name: "Optional", weight: 101 }],
    ["non-finite weight", { name: "Optional", weight: "Infinity" }],
    ["partially numeric weight", { name: "Optional", weight: "0abc" }],
    ["missing name", { weight: 0 }],
    ["blank name", { name: " ", weight: 0 }],
    ["non-string name", { name: 1, weight: 0 }],
  ]) {
    test(`rejects a criterion with ${label} without saving`, async (t) => {
      const { result, event, existingCriteria } = await submitRubric(t, [
        { name: "Execution", weight: 100 }, criterion,
      ]);
      assert.strictEqual(result.error?.statusCode, 400);
      assert.strictEqual(event.evaluationCriteria, existingCriteria);
      assert.strictEqual(event.save.mock.callCount(), 0);
    });
  }

  test("rejects a total outside the existing tolerance", async (t) => {
    const { result, event } = await submitRubric(t, [{ name: "Execution", weight: 80 }]);
    assert.strictEqual(result.error?.statusCode, 400);
    assert.match(result.error.message, /Current total: 80/);
    assert.strictEqual(event.save.mock.callCount(), 0);
  });

  test("allows an empty rubric to restore defaults", async (t) => {
    const { result, event } = await submitRubric(t, []);
    assert.strictEqual(result.status, 200);
    assert.deepStrictEqual(event.evaluationCriteria, []);
    assert.strictEqual(event.save.mock.callCount(), 1);
  });
});

describe("Public event discovery status filter", () => {
  const listEvents = eventsRouter.stack.find(
    ({ route }) => route?.path === "/" && route.methods.get
  ).route.stack.at(-1).handle;

  async function invokeList(query = {}) {
    const result = {};
    const req = { query };
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json(body) {
        result.body = body;
      },
    };
    await listEvents(req, res, error => { result.error = error; });
    return result;
  }

  function mockEventQueries(t) {
    const filters = [];
    const builder = {
      populate: () => builder,
      sort: () => builder,
      skip: () => builder,
      limit: async () => [],
    };
    const find = t.mock.method(Event, "find", query => {
      filters.push(query);
      return builder;
    });
    const countDocuments = t.mock.method(Event, "countDocuments", async (query) => {
      filters.push(query);
      return 0;
    });
    return { filters, find, countDocuments };
  }

  test("filters public discovery by supported status, defaulting to published", async (t) => {
    const { filters } = mockEventQueries(t);

    for (const [status, expected] of [
      ["Ongoing", "ongoing"],
      ["Completed", "completed"],
      ["Published", "published"],
      [undefined, "published"],
    ]) {
      const result = await invokeList(status === undefined ? {} : { status });
      assert.strictEqual(result.status, 200);
      assert.strictEqual(filters.at(-1).status, expected);
      assert.strictEqual(filters.at(-1).visibility, "public");
    }
  });

  test("rejects non-public discovery statuses and malformed filters", async (t) => {
    const { find, countDocuments } = mockEventQueries(t);

    for (const status of ["draft", "cancelled", ["published"]]) {
      const result = await invokeList({ status });
      assert.strictEqual(result.error?.statusCode, 400);
    }

    assert.strictEqual(find.mock.callCount(), 0);
    assert.strictEqual(countDocuments.mock.callCount(), 0);
  });

  test("validates category filters and escapes search patterns", async (t) => {
    const { filters, find, countDocuments } = mockEventQueries(t);
    const result = await invokeList({ category: "hackathon", search: "AI.*" });

    assert.strictEqual(result.status, 200);
    const expectedFilter = {
      status: "published",
      visibility: "public",
      category: { $eq: "hackathon" },
      title: /AI\.\*/i,
    };
    assert.deepStrictEqual(filters, [expectedFilter, expectedFilter]);

    for (const query of [
      { category: ["hackathon"] },
      { category: { $ne: "other" } },
      { category: "$ne" },
      { search: ["AI"] },
      { search: { $ne: "" } },
    ]) {
      const invalid = await invokeList(query);
      assert.strictEqual(invalid.error?.statusCode, 400);
    }

    assert.strictEqual(find.mock.callCount(), 1);
    assert.strictEqual(countDocuments.mock.callCount(), 1);
  });
});

describe("Event maxParticipants capacity validation", () => {
  function eventWithCapacity(maxParticipants) {
    return new Event({
      organizer: "507f1f77bcf86cd799439011",
      title: "Capacity Check Event",
      description: "Event used to validate participant capacity rules.",
      eventStart: new Date("2026-12-01T09:00:00.000Z"),
      eventEnd: new Date("2026-12-03T18:00:00.000Z"),
      maxParticipants,
    });
  }

  test("rejects negative maxParticipants at the model boundary", async () => {
    const error = await eventWithCapacity(-1).validate().then(
      () => null,
      (err) => err
    );
    assert.ok(error);
    assert.ok(error.errors.maxParticipants);
    assert.match(error.errors.maxParticipants.message, /cannot be negative/);
  });

  test("rejects fractional maxParticipants", async () => {
    const error = await eventWithCapacity(2.5).validate().then(
      () => null,
      (err) => err
    );
    assert.ok(error);
    assert.ok(error.errors.maxParticipants);
  });

  test("accepts null, zero and positive maxParticipants", async () => {
    for (const capacity of [null, 0, 1, 500]) {
      await eventWithCapacity(capacity).validate();
    }
  });
});

describe("Event team-size validation", () => {
  function eventWithTeamSizes(overrides = {}) {
    return new Event({
      organizer: "507f1f77bcf86cd799439011",
      title: "Team Size Check Event",
      description: "Event used to validate team size rules.",
      eventStart: new Date("2026-12-01T09:00:00.000Z"),
      eventEnd: new Date("2026-12-03T18:00:00.000Z"),
      ...overrides,
    });
  }

  test("accepts one-member teams and the maximum of eight members", async () => {
    await eventWithTeamSizes({ minTeamSize: 1, maxTeamSize: 8 }).validate();
  });

  test("rejects a maximum team size above eight", async () => {
    const error = await eventWithTeamSizes({ maxTeamSize: 9 }).validate().then(
      () => null,
      (err) => err
    );
    assert.ok(error);
    assert.ok(error.errors.maxTeamSize);
    assert.match(error.errors.maxTeamSize.message, /cannot exceed 8/);
  });

  test("allows disabled team participation without team-size configuration", async () => {
    await eventWithTeamSizes({ allowTeam: false, minTeamSize: undefined, maxTeamSize: undefined }).validate();
  });
});
