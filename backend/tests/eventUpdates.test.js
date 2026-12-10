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
