import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEventCalendar,
  escapeICalText,
  foldICalLine,
  formatICalUtc,
} from "../src/utils/calendarExport.js";

const event = {
  _id: "event-1",
  title: "AI Summit",
  description: "A full-day event.",
  eventStart: "2026-12-08T00:00:00Z",
  eventEnd: "2026-12-08T02:00:00Z",
  submissionDeadline: "2026-12-08T01:30:00Z",
  location: "Main Hall",
  virtualLink: "https://meet.example.com/room",
  updatedAt: "2026-12-01T12:00:00Z",
};

test("UTC event and deadline timestamps use explicit UTC instants", () => {
  const calendar = buildEventCalendar({ event, rounds: [], now: "2026-12-01T00:00:00Z" });
  assert.match(calendar, /DTSTART:20261208T000000Z\r\nDTEND:20261208T020000Z/);
  assert.match(calendar, /SUMMARY:AI Summit\r\n/);
  assert.match(calendar, /DTSTART:20261208T013000Z\r\nDTEND:20261208T014500Z/);
});

test("offset dates convert to the same UTC instant", () => {
  assert.equal(formatICalUtc("2026-12-08T09:00:00+09:00"), "20261208T000000Z");
  assert.equal(formatICalUtc("2026-12-08T01:30:00-05:00"), "20261208T063000Z");
});

test("missing optional round dates and deadlines are omitted", () => {
  const calendar = buildEventCalendar({
    event,
    rounds: [
      { _id: "round-empty", name: "Empty", startDate: null, endDate: null, submissionDeadline: null },
      { _id: "round-start", name: "Start only", startDate: "2026-12-08T03:00:00Z" },
      { _id: "round-end", name: "End only", endDate: "2026-12-08T05:00:00Z" },
    ],
    now: "2026-12-01T00:00:00Z",
  });

  assert.doesNotMatch(calendar, /SUMMARY:Empty — AI Summit/);
  assert.match(calendar, /SUMMARY:Start only — AI Summit\r\n/);
  assert.match(calendar, /DTSTART:20261208T030000Z\r\nDTEND:20261208T040000Z/);
  assert.match(calendar, /SUMMARY:End only — AI Summit\r\n/);
  assert.match(calendar, /DTSTART:20261208T050000Z\r\nDTEND:20261208T051500Z/);
  assert.doesNotMatch(calendar, /Submission deadline — Empty/);
});

test("special characters are escaped and long UTF-8 lines are folded at 75 octets", () => {
  assert.equal(
    escapeICalText("A,B;C\\D\nE"),
    "A\\,B\\;C\\\\D\\nE"
  );

  const specialEvent = {
    ...event,
    title: "A,B;C\\D\nE",
    description: "界".repeat(80),
  };
  const calendar = buildEventCalendar({ event: specialEvent, rounds: [], now: "2026-12-01T00:00:00Z" });
  assert.match(calendar, /SUMMARY:A\\,B\\;C\\\\D\\nE\r\n/);

  const physicalLines = calendar.split("\r\n");
  for (const contentLine of physicalLines) {
    assert.ok(Buffer.byteLength(contentLine, "utf8") <= 75, `${contentLine} exceeds 75 octets`);
  }
  assert.ok(physicalLines.some((line) => line.startsWith(" ")));
  assert.ok(foldICalLine(`DESCRIPTION:${"界".repeat(40)}`).includes("\r\n "));
});

test("schedule updates keep stable UIDs and changed timestamps", () => {
  const oldCalendar = buildEventCalendar({
    event: { ...event, updatedAt: "2026-12-01T12:00:00Z" },
    rounds: [{
      _id: "round-1",
      name: "Proposal",
      startDate: "2026-12-08T03:00:00Z",
      endDate: "2026-12-08T04:00:00Z",
      updatedAt: "2026-12-01T12:00:00Z",
    }],
    now: "2026-12-01T00:00:00Z",
  });
  const newCalendar = buildEventCalendar({
    event: {
      ...event,
      eventStart: "2026-12-08T01:00:00Z",
      eventEnd: "2026-12-08T03:00:00Z",
      updatedAt: "2026-12-02T12:00:00Z",
    },
    rounds: [{
      _id: "round-1",
      name: "Proposal",
      startDate: "2026-12-08T04:00:00Z",
      endDate: "2026-12-08T05:00:00Z",
      updatedAt: "2026-12-02T12:00:00Z",
    }],
    now: "2026-12-02T00:00:00Z",
  });

  assert.match(oldCalendar, /UID:event-event-1-schedule@eventbuddy\.local/);
  assert.match(newCalendar, /UID:event-event-1-schedule@eventbuddy\.local/);
  assert.match(oldCalendar, /UID:round-event-1-round-1@eventbuddy\.local/);
  assert.match(newCalendar, /UID:round-event-1-round-1@eventbuddy\.local/);
  assert.match(newCalendar, /DTSTART:20261208T010000Z\r\nDTEND:20261208T030000Z/);
  assert.match(newCalendar, /DTSTART:20261208T040000Z\r\nDTEND:20261208T050000Z/);
  assert.doesNotMatch(newCalendar, /DTSTART:20261208T000000Z\r\nDTEND:20261208T020000Z/);
});
