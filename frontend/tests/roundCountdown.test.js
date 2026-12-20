import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_ROUND_REMAINING,
  getRoundDeadlineMs,
  getRoundRemaining,
  markRoundWarning,
  collectRoundWarnings,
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

describe("round warning history", () => {
  const warningSeconds = [900, 300, 60];

  test("two consecutive rounds each emit all three warnings exactly once", () => {
    const marksByRound = new Map();
    const first = makeRound();
    const second = makeRound({
      _id: "665f1c2e8b3a4d0012345679",
      name: "Final Round",
      order: 2,
      submissionDeadline: "2026-12-16T18:00:00.000Z",
    });
    const emitted = [];

    for (const round of [first, second]) {
      const deadline = getRoundDeadlineMs(round);
      // Simulate repeated timer callbacks within each threshold, as can
      // happen after an effect reruns with the same round ID.
      for (const seconds of warningSeconds) {
        const now = deadline - seconds * 1000;
        for (const tick of [now - 1000, now, now, now + 1000]) {
          const remaining = getRoundRemaining(deadline, tick);
          if (markRoundWarning(marksByRound, round._id, remaining.totalSeconds)) {
            emitted.push([round._id, remaining.totalSeconds]);
          }
        }
      }
    }

    assert.deepEqual(emitted, [first, second].flatMap(round =>
      warningSeconds.map(seconds => [round._id, seconds])
    ));
  });

  test("rounds sharing a deadline still have distinct warning histories", () => {
    const marksByRound = new Map();
    const first = makeRound();
    const second = makeRound({ _id: "another-round" });
    const deadline = getRoundDeadlineMs(first);
    const remaining = getRoundRemaining(deadline, deadline - 900000);

    assert.equal(getRoundDeadlineMs(second), deadline);
    assert.equal(markRoundWarning(marksByRound, first._id, remaining.totalSeconds), true);
    assert.equal(markRoundWarning(marksByRound, second._id, remaining.totalSeconds), true);
    // Revisiting the original round must not duplicate its warning.
    assert.equal(markRoundWarning(marksByRound, first._id, remaining.totalSeconds), false);
    assert.equal(markRoundWarning(marksByRound, second._id, remaining.totalSeconds), false);
  });

  test("same-ID updates and extensions preserve already-fired warnings", () => {
    const marksByRound = new Map();
    const round = makeRound();
    const deadline = getRoundDeadlineMs(round);
    assert.equal(markRoundWarning(marksByRound, round._id, 900), true);

    // Extend the same round; on the way down it reaches 15 minutes again.
    const extendedRemaining = getRoundRemaining(deadline, deadline, 900);
    assert.equal(markRoundWarning(marksByRound, { ...round }._id, extendedRemaining.totalSeconds), false);
    assert.equal(markRoundWarning(marksByRound, round._id, 300), true);
    assert.equal(markRoundWarning(marksByRound, round._id, 60), true);
  });

  test("non-warning ticks and missing round identities do not consume marks", () => {
    const marksByRound = new Map();
    const round = makeRound();
    for (const seconds of [901, 899, 301, 299, 61, 59, 0]) {
      assert.equal(markRoundWarning(marksByRound, round._id, seconds), false);
    }
    assert.equal(markRoundWarning(marksByRound, undefined, 900), false);
    assert.equal(marksByRound.size, 0);
    assert.equal(markRoundWarning(marksByRound, round._id, 900), true);
  });
});

describe("round warning threshold crossings", () => {
  test("delayed callbacks cross all three warning thresholds without exact ticks", () => {
    const marks = new Map();
    const deadline = 2000000;
    const secondsAt = now => getRoundRemaining(deadline, now).totalSeconds;
    for (const [before, after, threshold] of [[901, 898, 900], [301, 297, 300], [61, 58, 60]]) {
      assert.deepEqual(collectRoundWarnings(marks, "round", secondsAt(deadline - before * 1000), secondsAt(deadline - after * 1000)), [threshold]);
    }
  });

  test("background resume catches multiple crossed marks once", () => {
    const marks = new Map();
    assert.deepEqual(collectRoundWarnings(marks, "round", 901, 58), [900, 300, 60]);
    assert.deepEqual(collectRoundWarnings(marks, "round", 901, 58), []);
    assert.deepEqual(collectRoundWarnings(marks, "round", 58, 57), []);
  });

  test("mounting below a threshold does not replay it", () => {
    const marks = new Map();
    assert.deepEqual(collectRoundWarnings(marks, "round", 250, 250), []);
    assert.deepEqual(collectRoundWarnings(marks, "round", 250, 249), []);
    assert.deepEqual(collectRoundWarnings(marks, "round", 249, 59), [60]);
  });

  test("extensions and revisiting rounds do not repeat warnings", () => {
    const marks = new Map();
    assert.deepEqual(collectRoundWarnings(marks, "a", 901, 899), [900]);
    assert.deepEqual(collectRoundWarnings(marks, "a", 899, 1000), []);
    assert.deepEqual(collectRoundWarnings(marks, "a", 1000, 899), []);
    assert.deepEqual(collectRoundWarnings(marks, "b", 1000, 899), [900]);
  });

  test("expired rounds and missing identities do not emit warnings", () => {
    const marks = new Map();
    assert.deepEqual(collectRoundWarnings(marks, "a", 901, 0), []);
    assert.deepEqual(collectRoundWarnings(marks, undefined, 901, 899), []);
    assert.deepEqual(collectRoundWarnings(marks, "a", undefined, 899), []);
  });
});
