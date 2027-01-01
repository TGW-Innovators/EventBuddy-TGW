process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
require("./fixtures/stubRoundNotificationRecipients").stubRoundNotificationRecipients();
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const User = require("../models/User");
const Event = require("../models/Event");
const Round = require("../models/Round");
const roundsRouter = require("../routes/rounds");
const { errorHandler } = require("../utils/errorHandler");
const {
  ROUND_RUBRIC_MAX_NAME_LENGTH,
  ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH,
  validateAndNormalizeRoundRubrics,
} = require("../utils/roundRubricValidation");

function makeQuery(result) {
  const q = {
    select: () => q,
    populate: () => q,
    sort: () => q,
    limit: () => q,
    skip: () => q,
    lean: () => Promise.resolve(result),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return q;
}

describe("Round Rubrics Model & Validator Tests", () => {
  const validEventId = new mongoose.Types.ObjectId();

  function buildRound(rubrics, extra = {}) {
    return new Round({
      event: validEventId,
      name: "Qualifier Round",
      order: 1,
      ...(rubrics !== undefined && { rubrics }),
      ...extra,
    });
  }

  async function expectValidationError(doc) {
    let caught = null;
    try {
      await doc.validate();
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, "Expected Mongoose validation error");
    assert.equal(caught.name, "ValidationError");
    return caught;
  }

  test("persists and normalizes valid rubrics (trimmed names/descriptions and decimal weights)", async () => {
    const round = buildRound([
      {
        name: "  Innovation  ",
        description: "  Originality and creative depth  ",
        weight: "33.33",
      },
      {
        name: "Execution",
        description: "   ",
        weight: 33.33,
      },
      {
        name: "Impact",
        weight: 33.34,
      },
    ]);

    await round.validate();

    assert.equal(round.rubrics.length, 3);
    assert.deepStrictEqual(
      round.rubrics.map((r) => ({
        name: r.name,
        description: r.description,
        weight: r.weight,
      })),
      [
        {
          name: "Innovation",
          description: "Originality and creative depth",
          weight: 33.33,
        },
        { name: "Execution", description: "", weight: 33.33 },
        { name: "Impact", description: "", weight: 33.34 },
      ]
    );
  });

  test("accepts empty rubrics array and zero-weight criterion alongside 100%", async () => {
    const emptyRound = buildRound([]);
    await emptyRound.validate();
    assert.deepStrictEqual(emptyRound.rubrics, []);

    const zeroWeightRound = buildRound([
      { name: "Bonus", weight: 0 },
      { name: "Core", weight: 100 },
    ]);
    await zeroWeightRound.validate();
    assert.equal(zeroWeightRound.rubrics[0].weight, 0);
    assert.equal(zeroWeightRound.rubrics[1].weight, 100);
  });

  test("rejects case-insensitive duplicate criterion names with rubrics.1.name", async () => {
    const round = buildRound([
      { name: "Innovation", weight: 50 },
      { name: "  innovation  ", weight: 50 },
    ]);

    const err = await expectValidationError(round);
    assert.ok(err.errors["rubrics.1.name"]);
    assert.match(err.errors["rubrics.1.name"].message, /unique/i);
  });

  test("rejects blank, whitespace-only, missing, and >100-char criterion names on model", async () => {
    for (const badName of [
      "",
      "   ",
      undefined,
      "a".repeat(ROUND_RUBRIC_MAX_NAME_LENGTH + 1),
    ]) {
      const round = buildRound([{ name: badName, weight: 100 }]);
      const err = await expectValidationError(round);
      assert.ok(
        err.errors["rubrics.0.name"],
        `Expected rubrics.0.name error for ${JSON.stringify(badName)}`
      );
    }

    const maxValidNameRound = buildRound([
      { name: `  ${"a".repeat(ROUND_RUBRIC_MAX_NAME_LENGTH)}  `, weight: 100 },
    ]);
    await maxValidNameRound.validate();
    assert.equal(
      maxValidNameRound.rubrics[0].name.length,
      ROUND_RUBRIC_MAX_NAME_LENGTH
    );
  });

  test("rejects criterion description exceeding max length on model", async () => {
    const round = buildRound([
      {
        name: "Quality",
        description: "d".repeat(ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH + 1),
        weight: 100,
      },
    ]);
    const err = await expectValidationError(round);
    assert.ok(err.errors["rubrics.0.description"]);
  });

  test("rejects invalid and non-finite weights on model", async () => {
    for (const badWeight of [
      -1,
      -0.01,
      100.01,
      101,
      "",
      null,
      undefined,
      "abc",
      NaN,
      Infinity,
      -Infinity,
    ]) {
      const round = buildRound([{ name: "Quality", weight: badWeight }]);
      const err = await expectValidationError(round);
      assert.ok(
        err.errors["rubrics.0.weight"],
        `Expected rubrics.0.weight error for ${String(badWeight)}`
      );
    }
  });

  test("rejects invalid total weights with field 'rubrics' on model", async () => {
    for (const rubrics of [
      [{ name: "Only", weight: 50 }],
      [
        { name: "First", weight: 45 },
        { name: "Second", weight: 45 },
      ],
      [
        { name: "First", weight: 55 },
        { name: "Second", weight: 55 },
      ],
    ]) {
      const err = await expectValidationError(buildRound(rubrics));
      assert.ok(err.errors.rubrics);
      assert.match(err.errors.rubrics.message, /100%/);
    }
  });

  test("enforces decimal weights and 100 +/- 1 tolerance boundaries on model", async () => {
    for (const validRubrics of [
      [
        { name: "A", weight: 33.33 },
        { name: "B", weight: 33.33 },
        { name: "C", weight: 33.34 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 49 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 51 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 49.01 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 50.99 },
      ],
    ]) {
      await buildRound(validRubrics).validate();
    }

    for (const invalidRubrics of [
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 48.99 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 51.01 },
      ],
    ]) {
      const err = await expectValidationError(buildRound(invalidRubrics));
      assert.ok(err.errors.rubrics);
    }
  });

  test("validateAndNormalizeRoundRubrics rejects non-string names, booleans, whitespace weights, and JS non-finite values", () => {
    for (const badName of ["", "   ", undefined, null, 123, true, {}, []]) {
      const result = validateAndNormalizeRoundRubrics([
        { name: badName, weight: 100 },
      ]);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.field === "rubrics.0.name"));
    }

    for (const badWeight of [
      -1,
      101,
      "",
      "   ",
      null,
      undefined,
      "abc",
      true,
      false,
      NaN,
      Infinity,
      -Infinity,
    ]) {
      const result = validateAndNormalizeRoundRubrics([
        { name: "Criterion", weight: badWeight },
      ]);
      assert.equal(result.valid, false);
      assert.ok(
        result.errors.some((e) => e.field === "rubrics.0.weight"),
        `Expected rubrics.0.weight error for ${String(badWeight)}`
      );
    }
  });

  test("legacy round compatibility: hydrating a legacy round and updating unrelated fields without modifying rubrics passes validate()", async () => {
    const legacyRound = Round.hydrate({
      _id: new mongoose.Types.ObjectId(),
      event: validEventId,
      name: "Legacy Round",
      order: 1,
      status: "upcoming",
      rubrics: [
        {
          _id: new mongoose.Types.ObjectId(),
          name: "Legacy Criterion",
          description: "",
          weight: 25,
        },
      ],
    });

    assert.equal(legacyRound.isNew, false);
    assert.equal(legacyRound.isModified("rubrics"), false);

    legacyRound.status = "active";
    legacyRound.name = "Legacy Round Renamed";
    assert.equal(legacyRound.isModified("rubrics"), false);

    await legacyRound.validate();
    assert.equal(legacyRound.rubrics[0].weight, 25);

    // Even legacy rounds with pre-existing out-of-range subdoc values must allow
    // unrelated field updates when rubrics is not modified.
    const legacyOutOfRange = Round.hydrate({
      _id: new mongoose.Types.ObjectId(),
      event: validEventId,
      name: "Legacy Out Of Range Round",
      order: 2,
      status: "upcoming",
      rubrics: [
        {
          _id: new mongoose.Types.ObjectId(),
          name: "Legacy Heavy Weight",
          description: "",
          weight: 150,
        },
      ],
    });
    legacyOutOfRange.status = "active";
    assert.equal(legacyOutOfRange.isModified("rubrics"), false);
    await legacyOutOfRange.validate();
    assert.equal(legacyOutOfRange.rubrics[0].weight, 150);

    // Modifying rubrics explicitly re-triggers rubric validation
    legacyRound.rubrics = [{ name: "Legacy Criterion", weight: 25 }];
    assert.equal(legacyRound.isModified("rubrics"), true);
    const err = await expectValidationError(legacyRound);
    assert.ok(err.errors.rubrics);
  });
});

describe("Round Rubrics API Routes Integration Tests (POST & PUT)", () => {
  let server;
  let baseUrl;

  const ids = {
    admin: new mongoose.Types.ObjectId().toString(),
    org: new mongoose.Types.ObjectId().toString(),
    otherOrg: new mongoose.Types.ObjectId().toString(),
    participant: new mongoose.Types.ObjectId().toString(),
    event: new mongoose.Types.ObjectId().toString(),
    existingRound: new mongoose.Types.ObjectId().toString(),
    legacyRound: new mongoose.Types.ObjectId().toString(),
  };

  const mockUsers = {
    [ids.admin]: {
      _id: ids.admin,
      role: "admin",
      email: "admin@eb.test",
      isVerified: true,
    },
    [ids.org]: {
      _id: ids.org,
      role: "organizer",
      email: "org@eb.test",
      isVerified: true,
    },
    [ids.otherOrg]: {
      _id: ids.otherOrg,
      role: "organizer",
      email: "other@eb.test",
      isVerified: true,
    },
    [ids.participant]: {
      _id: ids.participant,
      role: "participant",
      email: "participant@eb.test",
      isVerified: true,
    },
  };

  let mockEvent;
  let roundStore;
  let createPayloads;
  let eventSaveSpyCount;
  let eventUpdateSpyCount;

  const orig = {
    UserFindById: User.findById,
    EventFindById: Event.findById,
    EventFindByIdAndUpdate: Event.findByIdAndUpdate,
    EventUpdateOne: Event.updateOne,
    RoundFindOne: Round.findOne,
    RoundCreate: Round.create,
    RoundFindById: Round.findById,
  };

  function signToken(userId) {
    return jwt.sign({ id: userId }, process.env.JWT_SECRET, {
      expiresIn: "1h",
    });
  }

  function hydrateRoundWithSave(plainDoc) {
    const doc = Round.hydrate(plainDoc);
    if (mockEvent && doc.event?.toString() === mockEvent._id.toString()) {
      doc.set(
        "event",
        Event.hydrate({
          _id: mockEvent._id,
          organizer: mockEvent.organizer,
        })
      );
    }
    doc.save = async function () {
      await this.validate();
      const obj = this.toObject();
      obj.event = mockEvent._id;
      roundStore.set(obj._id.toString(), obj);
      return this;
    };
    return doc;
  }

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    User.findById = (id) => {
      const key = id?.toString();
      const user =
        key && Object.prototype.hasOwnProperty.call(mockUsers, key)
          ? mockUsers[key]
          : null;
      return makeQuery(user);
    };

    Event.findById = (id) => {
      const key = id?.toString();
      return makeQuery(key === mockEvent._id.toString() ? mockEvent : null);
    };

    Event.findByIdAndUpdate = async () => {
      eventUpdateSpyCount += 1;
      return mockEvent;
    };
    Event.updateOne = async () => {
      eventUpdateSpyCount += 1;
      return { acknowledged: true };
    };

    Round.findOne = (filter) => {
      const eventId = filter?.event?.toString();
      const matching = [...roundStore.values()]
        .filter((r) => r.event?.toString() === eventId)
        .sort((a, b) => (b.order ?? 0) - (a.order ?? 0));
      return makeQuery(matching[0] || null);
    };

    Round.create = async (doc) => {
      createPayloads.push(doc);
      const round = new Round(doc);
      await round.validate();
      const savedObj = round.toObject();
      roundStore.set(savedObj._id.toString(), savedObj);
      return Round.hydrate(savedObj);
    };

    Round.findById = (id) => {
      const key = id?.toString();
      const stored = key ? roundStore.get(key) : null;
      return makeQuery(stored ? hydrateRoundWithSave(stored) : null);
    };

    const app = express();
    app.use(express.json());
    app.use("/api/rounds", roundsRouter);
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    createPayloads = [];
    eventSaveSpyCount = 0;
    eventUpdateSpyCount = 0;

    mockEvent = {
      _id: ids.event,
      title: "AI Summit Hackathon",
      organizer: ids.org,
      evaluationCriteria: [
        {
          name: "Event Overall",
          description: "Original event-level rubric",
          weight: 100,
        },
      ],
      save: async () => {
        eventSaveSpyCount += 1;
      },
    };

    roundStore = new Map([
      [
        ids.existingRound,
        {
          _id: new mongoose.Types.ObjectId(ids.existingRound),
          event: new mongoose.Types.ObjectId(ids.event),
          name: "Initial Round",
          description: "Existing round",
          roundType: "online",
          order: 1,
          status: "upcoming",
          isPublic: true,
          rubrics: [
            {
              _id: new mongoose.Types.ObjectId(),
              name: "Original Clarity",
              description: "Baseline criterion",
              weight: 60,
            },
            {
              _id: new mongoose.Types.ObjectId(),
              name: "Original Feasibility",
              description: "",
              weight: 40,
            },
          ],
        },
      ],
      [
        ids.legacyRound,
        {
          _id: new mongoose.Types.ObjectId(ids.legacyRound),
          event: new mongoose.Types.ObjectId(ids.event),
          name: "Legacy Round",
          description: "Created before strict rubric validation",
          roundType: "online",
          order: 2,
          status: "upcoming",
          isPublic: true,
          rubrics: [
            {
              _id: new mongoose.Types.ObjectId(),
              name: "Legacy Criterion",
              description: "",
              weight: 25,
            },
          ],
        },
      ],
    ]);
  });

  after(async () => {
    User.findById = orig.UserFindById;
    Event.findById = orig.EventFindById;
    Event.findByIdAndUpdate = orig.EventFindByIdAndUpdate;
    Event.updateOne = orig.EventUpdateOne;
    Round.findOne = orig.RoundFindOne;
    Round.create = orig.RoundCreate;
    Round.findById = orig.RoundFindById;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  async function requestJson(method, path, body, token = signToken(ids.org)) {
    const headers = { "Content-Type": "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  test("POST and PUT persist normalized trimmed names/descriptions and decimal weights with 201/200", async () => {
    const postRes = await requestJson("POST", `/api/rounds/event/${ids.event}`, {
      name: "Finals",
      rubrics: [
        {
          name: "  Innovation  ",
          description: "  Creative solution  ",
          weight: "33.33",
        },
        { name: "  Execution ", description: "   ", weight: 33.33 },
        { name: "Impact", weight: 33.34 },
      ],
    });

    assert.equal(postRes.status, 201);
    assert.equal(postRes.json.success, true);
    assert.equal(postRes.json.round.rubrics.length, 3);
    assert.deepStrictEqual(
      postRes.json.round.rubrics.map((r) => ({
        name: r.name,
        description: r.description,
        weight: r.weight,
      })),
      [
        { name: "Innovation", description: "Creative solution", weight: 33.33 },
        { name: "Execution", description: "", weight: 33.33 },
        { name: "Impact", description: "", weight: 33.34 },
      ]
    );

    const createdId = postRes.json.round._id;
    const storedAfterPost = roundStore.get(createdId);
    assert.equal(storedAfterPost.rubrics[0].weight, 33.33);
    assert.equal(storedAfterPost.rubrics[2].weight, 33.34);

    const putRes = await requestJson("PUT", `/api/rounds/${createdId}`, {
      rubrics: [
        {
          name: "  Design  ",
          description: "  Polish and UX  ",
          weight: 40.25,
        },
        {
          name: "Engineering",
          description: "  Architecture  ",
          weight: 59.75,
        },
      ],
    });

    assert.equal(putRes.status, 200);
    assert.equal(putRes.json.success, true);
    assert.deepStrictEqual(
      putRes.json.round.rubrics.map((r) => ({
        name: r.name,
        description: r.description,
        weight: r.weight,
      })),
      [
        { name: "Design", description: "Polish and UX", weight: 40.25 },
        { name: "Engineering", description: "Architecture", weight: 59.75 },
      ]
    );
  });

  test("POST and PUT return 400 with { success: false, message, errors: [{ field, message }] } on invalid rubrics", async () => {
    for (const [method, url] of [
      ["POST", `/api/rounds/event/${ids.event}`],
      ["PUT", `/api/rounds/${ids.existingRound}`],
    ]) {
      const nonArray = await requestJson(method, url, {
        name: "Invalid Shape",
        rubrics: "not-an-array",
      });
      assert.equal(nonArray.status, 400);
      assert.equal(nonArray.json.success, false);
      assert.equal(typeof nonArray.json.message, "string");
      assert.ok(Array.isArray(nonArray.json.errors));
      assert.deepStrictEqual(nonArray.json.errors[0], {
        field: "rubrics",
        message: "Rubrics must be an array of criteria.",
      });

      const nonObjectItem = await requestJson(method, url, {
        name: "Invalid Item",
        rubrics: ["plain-string"],
      });
      assert.equal(nonObjectItem.status, 400);
      assert.equal(nonObjectItem.json.success, false);
      assert.equal(nonObjectItem.json.errors[0].field, "rubrics.0");
      assert.equal(typeof nonObjectItem.json.errors[0].message, "string");
    }
    assert.equal(createPayloads.length, 0);
  });

  test("POST and PUT reject case-insensitive duplicate criterion names with field 'rubrics.1.name'", async () => {
    const payload = {
      name: "Duplicate Check",
      rubrics: [
        { name: "Innovation", weight: 50 },
        { name: "  innovation  ", weight: 50 },
      ],
    };

    for (const [method, url] of [
      ["POST", `/api/rounds/event/${ids.event}`],
      ["PUT", `/api/rounds/${ids.existingRound}`],
    ]) {
      const res = await requestJson(method, url, payload);
      assert.equal(res.status, 400);
      assert.equal(res.json.success, false);
      assert.ok(
        res.json.errors.some(
          (e) => e.field === "rubrics.1.name" && /unique/i.test(e.message)
        )
      );
    }
  });

  test("POST and PUT reject blank, whitespace-only, missing, non-string, and >100-char criterion names", async () => {
    const invalidNames = [
      "",
      "   ",
      undefined,
      null,
      123,
      true,
      {},
      [],
      "a".repeat(ROUND_RUBRIC_MAX_NAME_LENGTH + 1),
    ];

    for (const badName of invalidNames) {
      const criterion =
        badName === undefined ? { weight: 100 } : { name: badName, weight: 100 };

      for (const [method, url] of [
        ["POST", `/api/rounds/event/${ids.event}`],
        ["PUT", `/api/rounds/${ids.existingRound}`],
      ]) {
        const res = await requestJson(method, url, {
          name: "Bad Criterion Name",
          rubrics: [criterion],
        });
        assert.equal(
          res.status,
          400,
          `Expected 400 for ${method} with name=${JSON.stringify(badName)}`
        );
        assert.equal(res.json.success, false);
        assert.ok(
          res.json.errors.some((e) => e.field === "rubrics.0.name"),
          `Expected rubrics.0.name error for ${JSON.stringify(badName)}`
        );
      }
    }

    const maxValidRes = await requestJson(
      "POST",
      `/api/rounds/event/${ids.event}`,
      {
        name: "Max Name Length",
        rubrics: [
          {
            name: `  ${"x".repeat(ROUND_RUBRIC_MAX_NAME_LENGTH)}  `,
            weight: 100,
          },
        ],
      }
    );
    assert.equal(maxValidRes.status, 201);
    assert.equal(
      maxValidRes.json.round.rubrics[0].name.length,
      ROUND_RUBRIC_MAX_NAME_LENGTH
    );
  });

  test("POST and PUT reject invalid and non-finite weights", async () => {
    const invalidWeights = [
      -1,
      -0.01,
      100.01,
      150,
      "",
      "   ",
      null,
      undefined,
      "abc",
      "10abc",
      true,
      false,
      "NaN",
      "Infinity",
      "-Infinity",
    ];

    for (const badWeight of invalidWeights) {
      const criterion =
        badWeight === undefined
          ? { name: "Criterion" }
          : { name: "Criterion", weight: badWeight };

      for (const [method, url] of [
        ["POST", `/api/rounds/event/${ids.event}`],
        ["PUT", `/api/rounds/${ids.existingRound}`],
      ]) {
        const res = await requestJson(method, url, {
          name: "Bad Weight",
          rubrics: [criterion],
        });
        assert.equal(
          res.status,
          400,
          `Expected 400 for ${method} with weight=${JSON.stringify(badWeight)}`
        );
        assert.equal(res.json.success, false);
        assert.ok(
          res.json.errors.some((e) => e.field === "rubrics.0.weight"),
          `Expected rubrics.0.weight error for ${JSON.stringify(badWeight)}`
        );
      }
    }
  });

  test("POST and PUT reject invalid total weights with field 'rubrics'", async () => {
    const badTotals = [
      [{ name: "Single", weight: 50 }],
      [
        { name: "First", weight: 45 },
        { name: "Second", weight: 45 },
      ],
      [
        { name: "First", weight: 55 },
        { name: "Second", weight: 55 },
      ],
    ];

    for (const rubrics of badTotals) {
      for (const [method, url] of [
        ["POST", `/api/rounds/event/${ids.event}`],
        ["PUT", `/api/rounds/${ids.existingRound}`],
      ]) {
        const res = await requestJson(method, url, {
          name: "Bad Total",
          rubrics,
        });
        assert.equal(res.status, 400);
        assert.equal(res.json.success, false);
        assert.ok(
          res.json.errors.some(
            (e) => e.field === "rubrics" && /100%/.test(e.message)
          )
        );
      }
    }
  });

  test("POST and PUT accept decimal weights and 100 +/- 1 tolerance boundaries and reject outside tolerance", async () => {
    const acceptedSets = [
      [
        { name: "A", weight: 33.33 },
        { name: "B", weight: 33.33 },
        { name: "C", weight: 33.34 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 49 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 51 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 49.01 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 50.99 },
      ],
    ];

    for (const rubrics of acceptedSets) {
      const postRes = await requestJson(
        "POST",
        `/api/rounds/event/${ids.event}`,
        { name: "Tolerance Accepted", rubrics }
      );
      assert.equal(postRes.status, 201);

      const putRes = await requestJson("PUT", `/api/rounds/${ids.existingRound}`, {
        rubrics,
      });
      assert.equal(putRes.status, 200);
    }

    const rejectedSets = [
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 48.99 },
      ],
      [
        { name: "A", weight: 50 },
        { name: "B", weight: 51.01 },
      ],
    ];

    for (const rubrics of rejectedSets) {
      const postRes = await requestJson(
        "POST",
        `/api/rounds/event/${ids.event}`,
        { name: "Tolerance Rejected", rubrics }
      );
      assert.equal(postRes.status, 400);
      assert.ok(postRes.json.errors.some((e) => e.field === "rubrics"));

      const putRes = await requestJson("PUT", `/api/rounds/${ids.existingRound}`, {
        rubrics,
      });
      assert.equal(putRes.status, 400);
      assert.ok(putRes.json.errors.some((e) => e.field === "rubrics"));
    }
  });

  test("empty rubrics [] is accepted on POST and clears existing custom rubrics on PUT", async () => {
    const postRes = await requestJson("POST", `/api/rounds/event/${ids.event}`, {
      name: "Empty Rubric Round",
      rubrics: [],
    });
    assert.equal(postRes.status, 201);
    assert.deepStrictEqual(postRes.json.round.rubrics, []);

    assert.equal(roundStore.get(ids.existingRound).rubrics.length, 2);
    const putRes = await requestJson("PUT", `/api/rounds/${ids.existingRound}`, {
      rubrics: [],
    });
    assert.equal(putRes.status, 200);
    assert.deepStrictEqual(putRes.json.round.rubrics, []);
    assert.deepStrictEqual(roundStore.get(ids.existingRound).rubrics, []);
  });

  test("omitting rubrics preserves existing round.rubrics on partial PUT and preserves default/omitted behavior on POST", async () => {
    const postRes = await requestJson("POST", `/api/rounds/event/${ids.event}`, {
      name: "Omitted Rubrics Round",
    });
    assert.equal(postRes.status, 201);
    assert.equal(Object.hasOwn(createPayloads[0], "rubrics"), false);
    assert.deepStrictEqual(postRes.json.round.rubrics, []);

    const originalRubrics = structuredClone(
      roundStore.get(ids.existingRound).rubrics
    );
    const putRes = await requestJson("PUT", `/api/rounds/${ids.existingRound}`, {
      name: "Renamed Without Rubrics",
      status: "active",
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.json.round.name, "Renamed Without Rubrics");
    assert.equal(putRes.json.round.status, "active");
    assert.equal(putRes.json.round.rubrics.length, 2);
    assert.deepStrictEqual(
      putRes.json.round.rubrics.map((r) => ({ name: r.name, weight: r.weight })),
      originalRubrics.map((r) => ({ name: r.name, weight: r.weight }))
    );
  });

  test("legacy round compatibility via PUT: updating unrelated fields succeeds without touching legacy rubrics", async () => {
    const putRes = await requestJson("PUT", `/api/rounds/${ids.legacyRound}`, {
      name: "Legacy Round Active",
      status: "active",
    });

    assert.equal(putRes.status, 200);
    assert.equal(putRes.json.round.name, "Legacy Round Active");
    assert.equal(putRes.json.round.status, "active");
    assert.equal(putRes.json.round.rubrics.length, 1);
    assert.equal(putRes.json.round.rubrics[0].weight, 25);

    const badModifyRes = await requestJson("PUT", `/api/rounds/${ids.legacyRound}`, {
      rubrics: [{ name: "Legacy Criterion", weight: 25 }],
    });
    assert.equal(badModifyRes.status, 400);
    assert.ok(badModifyRes.json.errors.some((e) => e.field === "rubrics"));
  });

  test("authorization: unauthenticated 401, participant and wrong organizer 403, event owner and admin allowed", async () => {
    const validRubrics = [{ name: "Overall", weight: 100 }];

    // Unauthenticated -> 401
    const unauthPost = await requestJson(
      "POST",
      `/api/rounds/event/${ids.event}`,
      { name: "Unauth", rubrics: validRubrics },
      null
    );
    assert.equal(unauthPost.status, 401);

    const unauthPut = await requestJson(
      "PUT",
      `/api/rounds/${ids.existingRound}`,
      { rubrics: validRubrics },
      null
    );
    assert.equal(unauthPut.status, 401);

    // Participant -> 403
    const partPost = await requestJson(
      "POST",
      `/api/rounds/event/${ids.event}`,
      { name: "Part", rubrics: validRubrics },
      signToken(ids.participant)
    );
    assert.equal(partPost.status, 403);

    const partPut = await requestJson(
      "PUT",
      `/api/rounds/${ids.existingRound}`,
      { rubrics: validRubrics },
      signToken(ids.participant)
    );
    assert.equal(partPut.status, 403);

    // Wrong organizer -> 403
    const wrongOrgPost = await requestJson(
      "POST",
      `/api/rounds/event/${ids.event}`,
      { name: "Wrong Org", rubrics: validRubrics },
      signToken(ids.otherOrg)
    );
    assert.equal(wrongOrgPost.status, 403);

    const wrongOrgPut = await requestJson(
      "PUT",
      `/api/rounds/${ids.existingRound}`,
      { rubrics: validRubrics },
      signToken(ids.otherOrg)
    );
    assert.equal(wrongOrgPut.status, 403);

    // Event owner organizer -> 201 / 200
    const ownerPost = await requestJson(
      "POST",
      `/api/rounds/event/${ids.event}`,
      { name: "Owner Round", rubrics: validRubrics },
      signToken(ids.org)
    );
    assert.equal(ownerPost.status, 201);

    const ownerPut = await requestJson(
      "PUT",
      `/api/rounds/${ids.existingRound}`,
      { rubrics: validRubrics },
      signToken(ids.org)
    );
    assert.equal(ownerPut.status, 200);

    // Admin -> 201 / 200
    const adminPost = await requestJson(
      "POST",
      `/api/rounds/event/${ids.event}`,
      { name: "Admin Round", rubrics: validRubrics },
      signToken(ids.admin)
    );
    assert.equal(adminPost.status, 201);

    const adminPut = await requestJson(
      "PUT",
      `/api/rounds/${ids.existingRound}`,
      { rubrics: [{ name: "Admin Criterion", weight: 100 }] },
      signToken(ids.admin)
    );
    assert.equal(adminPut.status, 200);
    assert.equal(adminPut.json.round.rubrics[0].name, "Admin Criterion");
  });

  test("event-level evaluationCriteria remains completely untouched when creating, updating, or clearing round rubrics", async () => {
    const initialEventCriteria = structuredClone(mockEvent.evaluationCriteria);

    const postRes = await requestJson("POST", `/api/rounds/event/${ids.event}`, {
      name: "Custom Round",
      rubrics: [
        { name: "Round Only A", weight: 40 },
        { name: "Round Only B", weight: 60 },
      ],
    });
    assert.equal(postRes.status, 201);
    assert.deepStrictEqual(mockEvent.evaluationCriteria, initialEventCriteria);

    const createdId = postRes.json.round._id;
    const putRes = await requestJson("PUT", `/api/rounds/${createdId}`, {
      rubrics: [{ name: "Updated Round Only", weight: 100 }],
    });
    assert.equal(putRes.status, 200);
    assert.deepStrictEqual(mockEvent.evaluationCriteria, initialEventCriteria);

    const clearRes = await requestJson("PUT", `/api/rounds/${createdId}`, {
      rubrics: [],
    });
    assert.equal(clearRes.status, 200);
    assert.deepStrictEqual(mockEvent.evaluationCriteria, initialEventCriteria);
    assert.equal(eventSaveSpyCount, 0);
    assert.equal(eventUpdateSpyCount, 0);
  });
});

const mongoUri = process.env.TEST_MONGO_URI;

describe(
  "Round Rubrics Live MongoDB Persistence Integration (#280)",
  { skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server" },
  () => {
    const { randomUUID } = require("node:crypto");
    const dbName = `round_rubrics_${randomUUID().slice(0, 12)}`;
    let mongoApp;
    let mongoServer;
    let mongoBaseUrl;
    let ownerUser;
    let orgEvent;

    before(async () => {
      await mongoose.connect(mongoUri, {
        dbName,
        serverSelectionTimeoutMS: 5000,
      });
      await Promise.all([User.init(), Event.init(), Round.init()]);

      mongoApp = express();
      mongoApp.use(express.json());
      mongoApp.use("/api/rounds", roundsRouter);
      mongoApp.use(errorHandler);
      mongoServer = mongoApp.listen(0, "127.0.0.1");
      await new Promise((resolve) => mongoServer.once("listening", resolve));
      mongoBaseUrl = `http://127.0.0.1:${mongoServer.address().port}`;
    });

    after(async () => {
      if (mongoServer) {
        await new Promise((resolve) => mongoServer.close(resolve));
      }
      if (mongoose.connection.readyState === 1) {
        try {
          await mongoose.connection.dropDatabase();
        } finally {
          await mongoose.disconnect();
        }
      }
    });

    beforeEach(async () => {
      await Promise.all([
        User.deleteMany({}),
        Event.deleteMany({}),
        Round.deleteMany({}),
      ]);

      const ownerId = new mongoose.Types.ObjectId();
      await User.collection.insertOne({
        _id: ownerId,
        name: "Organizer Owner",
        email: `org-${randomUUID()}@eb.test`,
        role: "organizer",
        isVerified: true,
      });
      ownerUser = { _id: ownerId, role: "organizer" };

      orgEvent = await Event.create({
        organizer: ownerUser._id,
        title: "Live Mongo Rubric Event",
        description: "Integration verification event",
        category: "hackathon",
        eventType: "virtual",
        eventStart: new Date("2026-06-01T10:00:00.000Z"),
        eventEnd: new Date("2026-06-02T10:00:00.000Z"),
        registrationStart: new Date("2026-05-01T10:00:00.000Z"),
        registrationEnd: new Date("2026-05-30T10:00:00.000Z"),
        evaluationCriteria: [
          {
            name: "Event Overall",
            description: "Event-level rubric must stay unchanged",
            weight: 100,
          },
        ],
      });
    });

    function signOwnerToken() {
      return jwt.sign(
        { id: ownerUser._id.toString(), role: ownerUser.role },
        process.env.JWT_SECRET || "default_secret",
        { expiresIn: "1h" }
      );
    }

    async function liveRequest(method, path, body) {
      const response = await fetch(`${mongoBaseUrl}${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${signOwnerToken()}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return {
        status: response.status,
        json: await response.json(),
      };
    }

    test("persists, preserves, updates, clears, and isolates Event.evaluationCriteria in live MongoDB", async () => {
      // 1. POST with valid rubrics persists normalized criteria
      const created = await liveRequest(
        "POST",
        `/api/rounds/event/${orgEvent._id}`,
        {
          name: "Qualifier Round",
          rubrics: [
            {
              name: "  Innovation  ",
              description: "  Creative depth  ",
              weight: "33.33",
            },
            { name: "Execution", weight: 33.33 },
            { name: "Impact", weight: 33.34 },
          ],
        }
      );
      assert.equal(created.status, 201);
      const roundId = created.json.round._id;

      let persisted = await Round.findById(roundId).lean();
      assert.equal(persisted.rubrics.length, 3);
      assert.equal(persisted.rubrics[0].name, "Innovation");
      assert.equal(persisted.rubrics[0].description, "Creative depth");
      assert.equal(persisted.rubrics[0].weight, 33.33);

      // 2. Partial PUT omitting rubrics preserves stored rubrics
      const partialUpdate = await liveRequest("PUT", `/api/rounds/${roundId}`, {
        description: "Updated round description",
      });
      assert.equal(partialUpdate.status, 200);
      persisted = await Round.findById(roundId).lean();
      assert.equal(persisted.rubrics.length, 3);
      assert.equal(persisted.description, "Updated round description");

      // 3. PUT with [] clears custom rubrics
      const cleared = await liveRequest("PUT", `/api/rounds/${roundId}`, {
        rubrics: [],
      });
      assert.equal(cleared.status, 200);
      persisted = await Round.findById(roundId).lean();
      assert.deepStrictEqual(persisted.rubrics, []);

      // 4. Invalid POST rejects with 400 and writes nothing to MongoDB
      const countBeforeInvalid = await Round.countDocuments({
        event: orgEvent._id,
      });
      const invalidRes = await liveRequest(
        "POST",
        `/api/rounds/event/${orgEvent._id}`,
        {
          name: "Bad Round",
          rubrics: [{ name: "Broken", weight: 40 }],
        }
      );
      assert.equal(invalidRes.status, 400);
      assert.equal(
        await Round.countDocuments({ event: orgEvent._id }),
        countBeforeInvalid
      );

      // 5. Legacy round stored via raw collection with out-of-range weight:150 allows unrelated PUT
      const legacyId = new mongoose.Types.ObjectId();
      await Round.collection.insertOne({
        _id: legacyId,
        event: orgEvent._id,
        name: "Legacy DB Round",
        order: 99,
        status: "upcoming",
        rubrics: [{ name: "Legacy Metric", description: "", weight: 150 }],
      });
      const legacyUpdate = await liveRequest("PUT", `/api/rounds/${legacyId}`, {
        status: "active",
      });
      assert.equal(legacyUpdate.status, 200);
      const reloadedLegacy = await Round.findById(legacyId).lean();
      assert.equal(reloadedLegacy.status, "active");
      assert.equal(reloadedLegacy.rubrics[0].weight, 150);

      // 6. Event.evaluationCriteria remained untouched
      const reloadedEvent = await Event.findById(orgEvent._id).lean();
      assert.equal(reloadedEvent.evaluationCriteria.length, 1);
      assert.equal(reloadedEvent.evaluationCriteria[0].name, "Event Overall");
      assert.equal(reloadedEvent.evaluationCriteria[0].weight, 100);
    });
  }
);
