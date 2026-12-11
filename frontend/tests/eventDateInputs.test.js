import { after, test } from "node:test";
import assert from "node:assert/strict";
import { formatEventDateInputs, resolveEventDateInputs } from "../src/utils/eventDateInputs.js";

const originalTZ = process.env.TZ;
after(() => {
  if (originalTZ === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTZ;
  }
});

const savedEvent = {
  eventStart: "2026-12-08T00:00:12.345Z",
  eventEnd: "2026-12-08T02:30:34.567Z",
  registrationStart: "2026-12-01T00:30:00.000Z",
  registrationEnd: "2026-12-07T23:00:00.000Z",
  submissionDeadline: "2026-12-08T01:45:00.000Z",
};

test("all untouched times keep their saved instants in a non-UTC editor", () => {
  process.env.TZ = "Asia/Seoul";

  const inputs = formatEventDateInputs(savedEvent);
  assert.deepEqual(inputs, {
    eventStart: "2026-12-08T09:00",
    eventEnd: "2026-12-08T11:30",
    registrationStart: "2026-12-01T09:30",
    registrationEnd: "2026-12-08T08:00",
    submissionDeadline: "2026-12-08T10:45",
  });
  const resolved = resolveEventDateInputs(inputs, savedEvent);
  assert.deepEqual(JSON.parse(JSON.stringify(resolved)), savedEvent);
});

test("changed times use the editor's time zone and optional blank inputs clear the date", () => {
  process.env.TZ = "Asia/Seoul";

  const inputs = {
    ...formatEventDateInputs(savedEvent),
    eventStart: "2026-12-08T09:15",
    eventEnd: "2026-12-08T12:00",
    registrationStart: "2026-12-01T08:30",
    registrationEnd: "",
    submissionDeadline: "2026-12-08T11:00",
  };

  assert.deepEqual(JSON.parse(JSON.stringify(resolveEventDateInputs(inputs, savedEvent))), {
    eventStart: "2026-12-08T00:15:00.000Z",
    eventEnd: "2026-12-08T03:00:00.000Z",
    registrationStart: "2026-11-30T23:30:00.000Z",
    registrationEnd: null,
    submissionDeadline: "2026-12-08T02:00:00.000Z",
  });
});

test("an unchanged time in a repeated daylight-saving hour preserves its offset", () => {
  process.env.TZ = "America/New_York";

  const event = { eventStart: "2026-11-01T06:30:00.000Z" };
  const inputs = formatEventDateInputs(event);
  assert.equal(inputs.eventStart, "2026-11-01T01:30");
  assert.equal(resolveEventDateInputs(inputs, event).eventStart.toISOString(), event.eventStart);
});
