const ROUND_DATE_FIELDS = ["startDate", "endDate", "submissionDeadline"];

// Date-time values must carry an explicit UTC designator or offset. A bare
// datetime-local value has no unambiguous instant and must not depend on the
// server's time zone. Date-only values are treated as UTC midnight.
const ISO_ROUND_DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2}))?$/;

function hasValidOffset(offset) {
  if (!offset || offset === "Z") return true;
  const hours = Number(offset.slice(1, 3));
  const minutes = Number(offset.slice(4, 6));
  return hours <= 23 && minutes <= 59;
}

/**
 * Parse a round date value. Date-time strings are only accepted when they
 * include an explicit timezone (Z or +/-HH:MM), so the resulting instant is
 * independent of the server timezone.
 */
function parseStrictDate(raw) {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : new Date(raw.getTime());
  }

  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoMatch = ISO_ROUND_DATE_PATTERN.exec(trimmed);
  if (!isoMatch) return null;

  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);

  const check = new Date(Date.UTC(year, month - 1, day));

  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  if (isoMatch[4] !== undefined) {
    const hour = Number(isoMatch[4]);
    const minute = Number(isoMatch[5]);
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;

    if (hour > 23 || minute > 59 || second > 59) return null;
    if (!hasValidOffset(isoMatch[8])) return null;
  }

  const normalized = isoMatch[4] !== undefined ? trimmed.replace(" ", "T") : trimmed;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Parse and validate round date fields and their chronological ordering.
 * Empty strings and null clear optional dates; undefined preserves existing values.
 */
function parseAndValidateRoundDates(input, existing = null) {
  const parsed = {};

  for (const field of ROUND_DATE_FIELDS) {
    const raw = input[field];

    if (raw === undefined) {
      parsed[field] = existing ? existing[field] ?? null : null;
      continue;
    }

    if (raw === null || raw === "") {
      parsed[field] = null;
      continue;
    }

    const date = parseStrictDate(raw);

    if (!date) {
      return { error: `Invalid ${field}: must be a valid date.` };
    }

    parsed[field] = date;
  }

  if (parsed.startDate && parsed.endDate && parsed.startDate >= parsed.endDate) {
    return { error: "Round start date must be earlier than end date." };
  }

  if (
    parsed.submissionDeadline &&
    parsed.endDate &&
    parsed.submissionDeadline > parsed.endDate
  ) {
    return {
      error: "Submission deadline must be at or before the round end date.",
    };
  }

  return { dates: parsed };
}

module.exports = {
  ROUND_DATE_FIELDS,
  parseStrictDate,
  parseAndValidateRoundDates,
};
