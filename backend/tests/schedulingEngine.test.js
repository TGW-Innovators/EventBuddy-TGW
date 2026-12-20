const { test } = require("node:test");
const assert = require("node:assert/strict");
const { bookingSchema, keys, intervalsOverlap, conflicts, suggestAlternatives } = require("../utils/schedulingEngine");
const booking = (overrides = {}) => bookingSchema.parse({
  start: "2027-01-01T10:00:00Z", end: "2027-01-01T11:00:00Z", venue: "Room A",
  speakers: ["Speaker A"], resources: ["Projector A"], ...overrides,
});
test("adjacent intervals do not overlap", () => {
  assert.equal(intervalsOverlap(booking(), booking({ start: "2027-01-01T11:00:00Z", end: "2027-01-01T12:00:00Z" })), false);
});
test("venue, speaker and equipment conflicts are independently detected", () => {
  const existing = booking();
  for (const candidate of [
    booking({ speakers: [], resources: [] }),
    booking({ venue: "Room B", resources: [] }),
    booking({ venue: "Room B", speakers: [] }),
  ]) assert.equal(conflicts(candidate, [{ ...existing, keys: keys(existing) }]), true);
  assert.equal(conflicts(booking({ venue: "Room B", speakers: [], resources: [] }), [{ ...existing, keys: keys(existing) }]), false);
});
test("canonical keys and invalid times", () => {
  assert.deepEqual(keys(booking({ venue: " ROOM A ", speakers: ["Speaker A", "speaker a"] })), keys(booking()));
  assert.throws(() => booking({ end: "2027-01-01T09:00:00Z" }));
  assert.throws(() => booking({ start: "2027-01-01T10:00:00" }));
});
test("suggestions respect duration, all resources and event bounds", () => {
  const b = booking({ alternativeVenues: ["Room B"] });
  const existing = [{ ...b, keys: keys(b) }];
  const options = suggestAlternatives(b, existing, new Date("2027-01-01T12:00:00Z"));
  assert.ok(options.length);
  for (const option of options) {
    assert.equal(conflicts({ ...b, ...option }, existing), false);
    assert.equal(option.end - option.start, 3600000);
    assert.ok(option.end <= new Date("2027-01-01T12:00:00Z"));
  }
});
