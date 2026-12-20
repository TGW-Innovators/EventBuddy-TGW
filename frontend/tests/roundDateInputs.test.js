import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  formatRoundDateInputs,
  resolveRoundDateInputs,
} from "../src/utils/roundDateInputs.js";

const originalTZ = process.env.TZ;
after(() => {
  if (originalTZ === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTZ;
  }
});

const savedRound = {
  startDate: "2026-12-08T00:00:12.345Z",
  endDate: "2026-12-08T02:30:34.567Z",
  submissionDeadline: "2026-12-08T01:45:00.000Z",
};

test("untouched round times keep their saved instants in a non-UTC browser", () => {
  process.env.TZ = "Asia/Seoul";

  const inputs = formatRoundDateInputs(savedRound);
  assert.deepEqual(inputs, {
    startDate: "2026-12-08T09:00",
    endDate: "2026-12-08T11:30",
    submissionDeadline: "2026-12-08T10:45",
  });

  const resolved = resolveRoundDateInputs(inputs, savedRound);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(resolved).map(([field, date]) => [field, date.toISOString()])
    ),
    savedRound
  );
});

test("changed round times are converted from the browser timezone to explicit UTC", () => {
  process.env.TZ = "Asia/Seoul";

  const inputs = {
    ...formatRoundDateInputs(savedRound),
    startDate: "2026-12-08T09:15",
    endDate: "2026-12-08T12:00",
    submissionDeadline: "",
  };
  const resolved = resolveRoundDateInputs(inputs, savedRound);

  assert.equal(resolved.startDate.toISOString(), "2026-12-08T00:15:00.000Z");
  assert.equal(resolved.endDate.toISOString(), "2026-12-08T03:00:00.000Z");
  assert.equal(resolved.submissionDeadline, null);
});

test("the same saved instant formats and resolves consistently in a western timezone", () => {
  process.env.TZ = "America/Los_Angeles";

  const inputs = formatRoundDateInputs(savedRound);
  assert.deepEqual(inputs, {
    startDate: "2026-12-07T16:00",
    endDate: "2026-12-07T18:30",
    submissionDeadline: "2026-12-07T17:45",
  });
  assert.equal(
    resolveRoundDateInputs(inputs, savedRound).startDate.toISOString(),
    savedRound.startDate
  );

  const changed = resolveRoundDateInputs(
    { ...inputs, startDate: "2026-12-07T17:00" },
    savedRound
  );
  assert.equal(changed.startDate.toISOString(), "2026-12-08T01:00:00.000Z");
});

test("an unchanged repeated daylight-saving hour preserves its offset", () => {
  process.env.TZ = "America/New_York";

  const firstOccurrence = { startDate: "2026-11-01T05:30:00.000Z" };
  const secondOccurrence = { startDate: "2026-11-01T06:30:00.000Z" };

  for (const saved of [firstOccurrence, secondOccurrence]) {
    const inputs = formatRoundDateInputs(saved);
    assert.equal(inputs.startDate, "2026-11-01T01:30");
    assert.equal(
      resolveRoundDateInputs(inputs, saved).startDate.toISOString(),
      saved.startDate
    );
  }
});

test("changed daylight-saving times use the browser's offset at that date", () => {
  process.env.TZ = "America/New_York";

  const resolved = resolveRoundDateInputs(
    {
      startDate: "2026-03-08T03:30",
      endDate: "2026-03-08T05:00",
      submissionDeadline: "2026-11-01T02:30",
    },
    {}
  );

  // After spring-forward New York is UTC-4; after fall-back it is UTC-5.
  assert.equal(resolved.startDate.toISOString(), "2026-03-08T07:30:00.000Z");
  assert.equal(resolved.endDate.toISOString(), "2026-03-08T09:00:00.000Z");
  assert.equal(resolved.submissionDeadline.toISOString(), "2026-11-01T07:30:00.000Z");
});
