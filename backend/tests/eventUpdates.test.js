const { after, mock, test } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const EventAudit = require("../models/EventAudit");
const waitlistService = require("../utils/waitlistService");

mock.method(waitlistService, "promoteWaitlistedRegistrations", async () => []);
mock.method(EventAudit, "create", async (data) => data);
after(() => mock.restoreAll());

const eventsRouter = require("../routes/events");

const details = {
  title: "Updated Event",
  description: "An updated event description.",
  category: "workshop",
  eventType: "virtual",
  virtualLink: "https://meet.example.com/event",
  eventStart: "2026-12-08T00:00:00Z",
  eventEnd: "2026-12-08T01:00:00Z",
};

async function updateEvent(path, body) {
  const handler = eventsRouter.stack.find(
    ({ route }) => route?.path === path && route.methods.put
  ).route.stack.at(-1).handle;
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; },
  };
  await handler({ params: { id: "event" }, user: { role: "organizer", _id: "owner" }, body }, response,
    error => { if (error) throw error; });
  assert.equal(response.statusCode, 200);
  return response.body.event;
}

for (const status of ["published", "ongoing"]) {
  test(`editing event details without a status preserves ${status}`, async (t) => {
    const event = { _id: "event", organizer: "owner", status };
    t.mock.method(Event, "findById", async () => event);
    const write = t.mock.method(Event, "findOneAndUpdate", (_filter, { $set }) => ({
      populate: async () => ({ ...event, ...$set }),
    }));

    const updated = await updateEvent("/:id", details);

    assert.equal(updated.title, details.title);
    assert.equal(updated.status, status);
    assert.equal(Object.hasOwn(write.mock.calls[0].arguments[1].$set, "status"), false);
  });
}

test("the details route still accepts an explicit status", async (t) => {
  const event = { _id: "event", organizer: "owner", status: "draft" };
  t.mock.method(Event, "findById", async () => event);
  t.mock.method(Event, "findOneAndUpdate", (_filter, { $set }) => ({
    populate: async () => ({ ...event, ...$set }),
  }));

  const updated = await updateEvent("/:id", { ...details, status: "published" });
  assert.equal(updated.status, "published");
});

test("the dedicated status route can still publish an event", async (t) => {
  const event = { _id: "event", organizer: "owner", status: "draft", eventType: "virtual", virtualLink: details.virtualLink, save: t.mock.fn(async () => {}) };
  t.mock.method(Event, "findById", async () => event);

  const updated = await updateEvent("/:id/status", { status: "published" });
  assert.equal(updated.status, "published");
  assert.equal(event.save.mock.callCount(), 1);
});

// Route-level maxParticipants validation (create + update APIs), per review:
// negative and fractional capacities must be rejected by the routes
// themselves, while null / 0 (unlimited) and positive integers pass through.
async function invokeEventRoute(path, method, req) {
  const handler = eventsRouter.stack.find(
    ({ route }) => route?.path === path && route.methods[method]
  ).route.stack.at(-1).handle;
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; },
  };
  let error;
  await handler(req, response, (err) => { error = err; });
  return { response, error };
}

function capacityPayload(maxParticipants) {
  return { ...details, maxParticipants };
}

for (const maxParticipants of [-1, -100, 2.5]) {
  test(`create route rejects maxParticipants=${maxParticipants}`, async (t) => {
    const create = t.mock.method(Event, "create", async (data) => ({ _id: "event", ...data }));
    const { response, error } = await invokeEventRoute("/", "post", {
      user: { role: "organizer", _id: "owner" },
      body: capacityPayload(maxParticipants),
    });
    assert.equal(error?.statusCode, 400);
    assert.match(error.message, /maxParticipants/);
    assert.equal(response.statusCode, undefined);
    assert.equal(create.mock.callCount(), 0);
  });

  test(`update route rejects maxParticipants=${maxParticipants}`, async (t) => {
    const event = { _id: "event", organizer: "owner", status: "draft" };
    t.mock.method(Event, "findById", async () => event);
    const write = t.mock.method(Event, "findOneAndUpdate", (_filter, { $set }) => ({
      populate: async () => ({ ...event, ...$set }),
    }));
    const { response, error } = await invokeEventRoute("/:id", "put", {
      params: { id: "event" },
      user: { role: "organizer", _id: "owner" },
      body: capacityPayload(maxParticipants),
    });
    assert.equal(error?.statusCode, 400);
    assert.match(error.message, /maxParticipants/);
    assert.equal(response.statusCode, undefined);
    assert.equal(write.mock.callCount(), 0);
  });
}

for (const maxParticipants of [null, 0, 1, 500]) {
  test(`create route accepts maxParticipants=${maxParticipants}`, async (t) => {
    const create = t.mock.method(Event, "create", async (data) => ({ _id: "event", ...data }));
    const { response, error } = await invokeEventRoute("/", "post", {
      user: { role: "organizer", _id: "owner" },
      body: capacityPayload(maxParticipants),
    });
    assert.equal(error, undefined);
    assert.equal(response.statusCode, 201);
    assert.equal(response.body.event.maxParticipants, maxParticipants);
    assert.equal(create.mock.calls[0].arguments[0].maxParticipants, maxParticipants);
  });

  test(`update route accepts maxParticipants=${maxParticipants}`, async (t) => {
    const event = { _id: "event", organizer: "owner", status: "draft", registeredParticipantCount: 0 };
    t.mock.method(Event, "findById", async () => event);
    const write = t.mock.method(Event, "findOneAndUpdate", (_filter, { $set }) => ({
      populate: async () => ({ ...event, ...$set }),
    }));
    const { response, error } = await invokeEventRoute("/:id", "put", {
      params: { id: "event" },
      user: { role: "organizer", _id: "owner" },
      body: capacityPayload(maxParticipants),
    });
    assert.equal(error, undefined);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.event.maxParticipants, maxParticipants);
    assert.equal(write.mock.calls[0].arguments[1].$set.maxParticipants, maxParticipants);
  });
}

// Team size limits must be valid at both event API write boundaries.
for (const field of ["minTeamSize", "maxTeamSize"]) {
  for (const value of [0, -1, 1.5, ...(field === "maxTeamSize" ? [9] : [])]) {
    for (const [label, path, method] of [
      ["create", "/", "post"],
      ["update", "/:id", "put"],
    ]) {
      test(`${label} route rejects ${field}=${value}`, async (t) => {
        const create = t.mock.method(Event, "create", async (data) => ({ _id: "event", ...data }));
        const event = { _id: "event", organizer: "owner", status: "draft" };
        t.mock.method(Event, "findById", async () => event);
        const write = t.mock.method(Event, "findOneAndUpdate", () => {
          throw new Error("Invalid event should not be updated");
        });
        const { response, error } = await invokeEventRoute(path, method, {
          params: { id: "event" },
          user: { role: "organizer", _id: "owner" },
          body: { ...details, [field]: value },
        });

        assert.equal(error?.statusCode, 400);
        assert.match(error.message, new RegExp(field));
        assert.equal(response.statusCode, undefined);
        assert.equal(create.mock.callCount(), 0);
        assert.equal(write.mock.callCount(), 0);
      });
    }
  }
}

for (const [minTeamSize, maxTeamSize] of [[1, 1], [2, 4], [3, 8]]) {
  for (const [label, path, method] of [
    ["create", "/", "post"],
    ["update", "/:id", "put"],
  ]) {
    test(`${label} route accepts valid team sizes ${minTeamSize}-${maxTeamSize}`, async (t) => {
      const create = t.mock.method(Event, "create", async (data) => ({ _id: "event", ...data }));
      const event = { _id: "event", organizer: "owner", status: "draft" };
      t.mock.method(Event, "findById", async () => event);
      const write = t.mock.method(Event, "findOneAndUpdate", (_filter, { $set }) => ({
        populate: async () => ({ ...event, ...$set }),
      }));
      const { response, error } = await invokeEventRoute(path, method, {
        params: { id: "event" },
        user: { role: "organizer", _id: "owner" },
        body: { ...details, minTeamSize, maxTeamSize },
      });

      assert.equal(error, undefined);
      assert.equal(response.statusCode, label === "create" ? 201 : 200);
      assert.equal(create.mock.callCount(), Number(label === "create"));
      assert.equal(write.mock.callCount(), Number(label === "update"));
    });
  }
}

for (const [label, path, method] of [
  ["create", "/", "post"],
  ["update", "/:id", "put"],
]) {
  test(`${label} route accepts allowTeam=false without team-size configuration`, async (t) => {
    const create = t.mock.method(Event, "create", async (data) => ({ _id: "event", ...data }));
    const event = { _id: "event", organizer: "owner", status: "draft" };
    t.mock.method(Event, "findById", async () => event);
    const write = t.mock.method(Event, "findOneAndUpdate", (_filter, { $set }) => ({
      populate: async () => ({ ...event, ...$set }),
    }));
    const { response, error } = await invokeEventRoute(path, method, {
      params: { id: "event" },
      user: { role: "organizer", _id: "owner" },
      body: { ...details, allowTeam: false },
    });

    assert.equal(error, undefined);
    assert.equal(response.statusCode, label === "create" ? 201 : 200);
    const written = label === "create"
      ? create.mock.calls[0].arguments[0]
      : write.mock.calls[0].arguments[1].$set;
    assert.equal(written.allowTeam, false);
    assert.equal(written.minTeamSize, 1);
    assert.equal(written.maxTeamSize, 4);
  });
}

const destinationCases = [
  ["physical", "", "", false],
  ["physical", "   ", "", false],
  ["physical", "Main Hall", "", true],
  ["virtual", "", "", false],
  ["virtual", "", "javascript:alert(1)", false],
  ["virtual", "", "not a URL", false],
  ["virtual", "", "https://meet.example.com/room", true],
  ["hybrid", "Main Hall", "", false],
  ["hybrid", "", "https://meet.example.com/room", false],
  ["hybrid", "Main Hall", "https://meet.example.com/room", true],
];

for (const [index, [eventType, location, virtualLink, valid]] of destinationCases.entries()) {
  for (const status of ["draft", "published"]) {
    test(`destination case ${index}: ${eventType} ${status} on create and edit`, async (t) => {
      const body = { ...details, eventType, location, virtualLink, status };
      const accepted = status === "draft" || valid;
      const create = t.mock.method(Event, "create", async data => ({ _id: "event", ...data }));
      const event = { _id: "event", organizer: "owner", status: "draft" };
      t.mock.method(Event, "findById", async () => event);
      const write = t.mock.method(Event, "findOneAndUpdate", (_filter, { $set }) => ({
        populate: async () => ({ ...event, ...$set }),
      }));
      const user = { role: "organizer", _id: "owner" };
      const created = await invokeEventRoute("/", "post", { user, body });
      const updated = await invokeEventRoute("/:id", "put", { user, body, params: { id: "event" } });
      if (accepted) {
        assert.equal(created.response.statusCode, 201);
        assert.equal(updated.response.statusCode, 200);
      } else {
        assert.equal(created.error?.statusCode, 400);
        assert.equal(updated.error?.statusCode, 400);
      }
      assert.equal(create.mock.callCount(), Number(accepted));
      assert.equal(write.mock.callCount(), Number(accepted));
    });
  }
  test(`destination case ${index}: status-only publication`, async (t) => {
    const event = { _id: "event", organizer: "owner", status: "draft", eventType, location, virtualLink, save: t.mock.fn(async () => {}) };
    t.mock.method(Event, "findById", async () => event);
    const { response, error } = await invokeEventRoute("/:id/status", "put", {
      user: { role: "organizer", _id: "owner" }, params: { id: "event" }, body: { status: "published" },
    });
    if (valid) assert.equal(response.statusCode, 200);
    else assert.equal(error?.statusCode, 400);
    assert.equal(event.save.mock.callCount(), Number(valid));
    assert.equal(event.status, valid ? "published" : "draft");
  });
}

test("omitting status cannot bypass destination validation on a published event", async (t) => {
  t.mock.method(Event, "findById", async () => ({ _id: "event", organizer: "owner", status: "published" }));
  const write = t.mock.method(Event, "findOneAndUpdate", () => { throw new Error("Unexpected write"); });
  const { error } = await invokeEventRoute("/:id", "put", {
    user: { role: "organizer", _id: "owner" }, params: { id: "event" }, body: { ...details, virtualLink: "" },
  });
  assert.equal(error?.statusCode, 400);
  assert.equal(write.mock.callCount(), 0);
});
