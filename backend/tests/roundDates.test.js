const { after, test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseStrictDate,
  parseAndValidateRoundDates,
} = require("../utils/roundDates");

const originalTZ = process.env.TZ;
after(() => {
  if (originalTZ === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTZ;
  }
});

test("explicitly zoned round dates parse to the same instants in any server timezone", () => {
  const inputs = [
    ["2026-06-01T10:00:00Z", "2026-06-01T10:00:00.000Z"],
    ["2026-06-01T15:30:00+05:30", "2026-06-01T10:00:00.000Z"],
    ["2026-06-01T06:00:00-04:00", "2026-06-01T10:00:00.000Z"],
    ["2026-06-01T10:00:00.123+00:00", "2026-06-01T10:00:00.123Z"],
  ];

  for (const tz of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
    process.env.TZ = tz;
    for (const [input, expected] of inputs) {
      assert.equal(parseStrictDate(input).toISOString(), expected, `${tz}: ${input}`);
    }
  }
});

test("offset-free date-time values are rejected instead of using the server timezone", () => {
  process.env.TZ = "Asia/Tokyo";

  for (const ambiguous of [
    "2026-06-01T10:00",
    "2026-06-01T10:00:00",
    "2026-06-01 10:00",
  ]) {
    assert.equal(parseStrictDate(ambiguous), null, ambiguous);
  }

  const result = parseAndValidateRoundDates({
    startDate: "2026-06-01T10:00",
    endDate: "2026-06-02T10:00Z",
  });
  assert.match(result.error, /Invalid startDate/);
});

test("date-only values remain UTC midnight and impossible dates stay invalid", () => {
  process.env.TZ = "America/New_York";

  assert.equal(parseStrictDate("2026-06-01").toISOString(), "2026-06-01T00:00:00.000Z");
  for (const impossible of ["2026-02-30", "2026-04-31T10:00:00Z", "2025-02-29"]) {
    assert.equal(parseStrictDate(impossible), null, impossible);
  }
});

test("unchanged round timestamps are preserved exactly on partial updates", () => {
  const existing = {
    startDate: new Date("2026-11-01T05:30:00.123Z"),
    endDate: new Date("2026-11-02T10:00:00.000Z"),
    submissionDeadline: new Date("2026-11-01T06:30:00.456Z"),
  };

  const result = parseAndValidateRoundDates({ name: "Renamed" }, existing);

  assert.equal(result.error, undefined);
  assert.deepEqual(result.dates, existing);
  assert.equal(result.dates.startDate.getTime(), existing.startDate.getTime());
  assert.equal(result.dates.submissionDeadline.getTime(), existing.submissionDeadline.getTime());
});

test("DST boundary offsets distinguish repeated local times and ordering uses resolved instants", () => {
  const first = parseStrictDate("2026-11-01T01:30:00-04:00");
  const second = parseStrictDate("2026-11-01T01:30:00-05:00");
  assert.equal(first.toISOString(), "2026-11-01T05:30:00.000Z");
  assert.equal(second.toISOString(), "2026-11-01T06:30:00.000Z");

  const summer = parseStrictDate("2026-03-08T03:30:00-04:00");
  const winter = parseStrictDate("2026-03-08T03:30:00-05:00");
  assert.equal(summer.toISOString(), "2026-03-08T07:30:00.000Z");
  assert.equal(winter.toISOString(), "2026-03-08T08:30:00.000Z");

  const invalidOrder = parseAndValidateRoundDates({
    startDate: "2026-11-01T06:00:00Z",
    endDate: "2026-11-01T01:30:00-04:00",
  });
  assert.match(invalidOrder.error, /start date must be earlier/);
});
