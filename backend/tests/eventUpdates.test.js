const { after, mock, test } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const waitlistService = require("../utils/waitlistService");

mock.method(waitlistService, "promoteWaitlistedRegistrations", async () => []);
after(() => mock.restoreAll());

const eventsRouter = require("../routes/events");

const details = {
  title: "Updated Event",
  description: "An updated event description.",
  category: "workshop",
  eventType: "virtual",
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
    const write = t.mock.method(Event, "findByIdAndUpdate", (id, { $set }) => ({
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
  t.mock.method(Event, "findByIdAndUpdate", (id, { $set }) => ({
    populate: async () => ({ ...event, ...$set }),
  }));

  const updated = await updateEvent("/:id", { ...details, status: "published" });
  assert.equal(updated.status, "published");
});

test("the dedicated status route can still publish an event", async (t) => {
  const event = { _id: "event", organizer: "owner", status: "draft", save: t.mock.fn(async () => {}) };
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
    const create = t.mock.method(Event, "create", async (data) => data);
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
    const write = t.mock.method(Event, "findByIdAndUpdate", (id, { $set }) => ({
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
    const create = t.mock.method(Event, "create", async (data) => data);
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
    const event = { _id: "event", organizer: "owner", status: "draft" };
    t.mock.method(Event, "findById", async () => event);
    const write = t.mock.method(Event, "findByIdAndUpdate", (id, { $set }) => ({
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
