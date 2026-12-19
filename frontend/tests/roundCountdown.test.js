import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_ROUND_REMAINING,
  getRoundDeadlineMs,
  getRoundRemaining,
} from "../src/utils/roundCountdown.js";

// Shaped like a Round document returned by GET /api/rounds/event/:eventId.
const makeRound = (overrides = {}) => ({
  _id: "665f1c2e8b3a4d0012345678",
  event: "665f1c2e8b3a4d0012340000",
  name: "Prototype Round",
  description: "",
  roundType: "online",
  order: 1,
  status: "active",
  startDate: "2026-12-14T09:00:00.000Z",
  endDate: "2026-12-16T18:00:00.000Z",
  submissionDeadline: "2026-12-15T18:00:00.000Z",
  isPublic: true,
  ...overrides,
});

describe("round countdown deadline", () => {
  test("reads the deadline from the Round submissionDeadline field", () => {
    const round = makeRound();

    assert.equal(Object.hasOwn(round, "deadline"), false);
    assert.equal(getRoundDeadlineMs(round), Date.parse("2026-12-15T18:00:00.000Z"));
  });

  test("returns null when there is no round, no deadline, or an invalid date", () => {
    assert.equal(getRoundDeadlineMs(undefined), null);
    assert.equal(getRoundDeadlineMs(makeRound({ submissionDeadline: null })), null);
    assert.equal(getRoundDeadlineMs(makeRound({ submissionDeadline: "not-a-date" })), null);
    // A legacy `deadline` field alone is not a Round deadline.
    assert.equal(getRoundDeadlineMs(makeRound({ submissionDeadline: null, deadline: "2026-12-15T18:00:00.000Z" })), null);
  });
});

describe("round countdown remaining time", () => {
  const deadline = getRoundDeadlineMs(makeRound());

  test("counts down for a round with a future deadline", () => {
    const now = deadline - (5 * 3600 + 23 * 60 + 30) * 1000;
    const first = getRoundRemaining(deadline, now);
    const later = getRoundRemaining(deadline, now + 2000);

    assert.deepEqual(first, { hours: 5, minutes: 23, seconds: 30, isEnded: false, totalSeconds: 19410 });
    assert.equal(later.totalSeconds, first.totalSeconds - 2);
    assert.equal(later.seconds, 28);
  });

  test("adds organizer extensions to the deadline", () => {
    const remaining = getRoundRemaining(deadline, deadline - 60 * 1000, 15 * 60);

    assert.equal(remaining.totalSeconds, 16 * 60);
    assert.equal(remaining.isEnded, false);
  });

  test("marks the round as ended once the deadline passes", () => {
    assert.deepEqual(getRoundRemaining(deadline, deadline), { hours: 0, minutes: 0, seconds: 0, isEnded: true, totalSeconds: 0 });
    assert.equal(getRoundRemaining(deadline, deadline + 5000).isEnded, true);
  });

  test("exposes a non-ended empty state for rounds without a deadline", () => {
    assert.deepEqual({ ...EMPTY_ROUND_REMAINING }, { hours: 0, minutes: 0, seconds: 0, isEnded: false, totalSeconds: 0 });
  });
});
