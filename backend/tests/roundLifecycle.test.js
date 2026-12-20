const { test } = require("node:test");
const assert = require("node:assert/strict");
const Round = require("../models/Round");
const { scheduledStatus, reconcileRounds } = require("../utils/roundLifecycle");

const start = new Date("2026-10-01T10:00Z");
const end = new Date("2026-10-01T11:00Z");
const event = { _id: "e1", status: "published", eventStart: start };
const round = { _id: "r1", event, status: "upcoming", startDate: start, endDate: end };

test("start is inclusive, end is exclusive and missed windows never activate", () => {
  assert.equal(scheduledStatus(round, new Date(+start - 1)), "upcoming");
  assert.equal(scheduledStatus(round, start), "active");
  assert.equal(scheduledStatus(round, new Date(+end - 1)), "active");
  assert.equal(scheduledStatus({ ...round, status: "active" }, end), "completed");
  assert.equal(scheduledStatus(round, new Date(+end + 1)), "completed");
});

test("missing dates only disable the corresponding transition", () => {
  assert.equal(scheduledStatus({ ...round, startDate: null }, start), "upcoming");
  assert.equal(scheduledStatus({ ...round, startDate: null }, end), "completed");
  assert.equal(scheduledStatus({ ...round, endDate: null }, end), "active");
  assert.equal(scheduledStatus({ ...round, startDate: null, endDate: null }, end), "upcoming");
});

test("manual and event holds take precedence", () => {
  for (const status of ["completed", "cancelled"]) {
    assert.equal(scheduledStatus({ ...round, status }, start), status);
  }
  assert.equal(scheduledStatus({ ...round, status: "active", schedulePaused: true }, end), "active");
  for (const parent of [null, { ...event, eventStart: end }, ...["draft", "cancelled", "completed"].map(status => ({ ...event, status }))]) {
    assert.equal(scheduledStatus({ ...round, event: parent }, start), "upcoming");
  }
  assert.equal(scheduledStatus({ ...round, event: { ...event, eventStart: end } }, end), "completed");
});

// Each worker reads its own snapshot. Apply the actual conditional filter
// against shared state to model another writer between read and update.
function setup(t, rows, beforeWrite = () => {}) {
  const messages = [];
  const io = { to: room => ({ emit: (name, data) => messages.push({ room, name, data }) }) };
  t.mock.method(Round, "find", () => ({
    select() { return this; },
    populate() { return this; },
    lean() { return this; },
    cursor() { return rows.map(row => ({ ...row })); },
  }));
  t.mock.method(Round, "updateOne", async (filter, update) => {
    const row = rows.find(item => item._id === filter._id);
    beforeWrite(row);
    const matches = Object.entries(filter).every(([key, value]) => {
      if (key === "event") return row.event._id === value;
      if (key === "schedulePaused") return row[key] !== value.$ne;
      return row[key] === value;
    });
    if (matches) Object.assign(row, update.$set);
    return { modifiedCount: Number(matches) };
  });
  return { io, messages };
}

test("overlaps advance independently with one private-safe event notification", async t => {
  const rows = [{ ...round }, { ...round, _id: "r2", isPublic: false }];
  const { io, messages } = setup(t, rows);
  await reconcileRounds(io, start);
  assert.deepEqual(rows.map(row => row.status), ["active", "active"]);
  assert.deepEqual(messages, [{ room: "event_e1", name: "rounds_updated", data: { eventId: "e1" } }]);
});

test("two workers and a retry emit once for a single transition", async t => {
  const rows = [{ ...round }];
  const { io, messages } = setup(t, rows);
  await Promise.all([reconcileRounds(io, end), reconcileRounds(io, end)]);
  await reconcileRounds(io, end);
  assert.equal(rows[0].status, "completed");
  assert.equal(messages.length, 1);
});

test("a concurrent cancellation, pause or reschedule prevents a stale write", async t => {
  const rows = [{ ...round }, { ...round, _id: "r2" }, { ...round, _id: "r3" }];
  const { io, messages } = setup(t, rows, row => {
    if (row._id === "r1") row.status = "cancelled";
    if (row._id === "r2") row.schedulePaused = true;
    if (row._id === "r3") row.endDate = new Date(+end + 1);
  });
  await reconcileRounds(io, end);
  assert.deepEqual(rows.map(row => row.status), ["cancelled", "upcoming", "upcoming"]);
  assert.deepEqual(messages, []);
});
