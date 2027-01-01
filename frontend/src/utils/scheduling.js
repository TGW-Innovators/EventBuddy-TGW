const MAX_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_RESOURCE_LENGTH = 120;
const MAX_SPEAKERS = 30;
const MAX_RESOURCES = 30;
const MAX_ALTERNATIVE_VENUES = 10;

const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const ISO_OFFSET_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/;
const OFFSET_RE = /^(Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/;

const INACTIVE_EVENT_STATUSES = new Set(["cancelled", "completed"]);

export const HOLD_STATUS_META = Object.freeze({
  confirmed: {
    label: "Confirmed Hold",
    description: "Reserved atomically and currently held for this event.",
  },
  advisory: {
    label: "Advisory Suggestion — Not Held",
    description:
      "Suggested alternatives are advisory only and do not hold resources. Availability is revalidated atomically when you submit a reservation.",
  },
});

export const COMMON_TIMEZONE_OFFSETS = Object.freeze([
  { value: "Z", label: "UTC (Z)" },
  { value: "-12:00", label: "UTC-12:00" },
  { value: "-11:00", label: "UTC-11:00" },
  { value: "-10:00", label: "UTC-10:00" },
  { value: "-09:00", label: "UTC-09:00" },
  { value: "-08:00", label: "UTC-08:00 (PST)" },
  { value: "-07:00", label: "UTC-07:00 (PDT/MST)" },
  { value: "-06:00", label: "UTC-06:00 (CST/MDT)" },
  { value: "-05:00", label: "UTC-05:00 (EST/CDT)" },
  { value: "-04:00", label: "UTC-04:00 (EDT/AST)" },
  { value: "-03:00", label: "UTC-03:00" },
  { value: "-02:00", label: "UTC-02:00" },
  { value: "-01:00", label: "UTC-01:00" },
  { value: "+01:00", label: "UTC+01:00 (CET/BST)" },
  { value: "+02:00", label: "UTC+02:00 (CEST/EET)" },
  { value: "+03:00", label: "UTC+03:00" },
  { value: "+03:30", label: "UTC+03:30" },
  { value: "+04:00", label: "UTC+04:00" },
  { value: "+05:00", label: "UTC+05:00" },
  { value: "+05:30", label: "UTC+05:30 (IST)" },
  { value: "+05:45", label: "UTC+05:45" },
  { value: "+06:00", label: "UTC+06:00" },
  { value: "+07:00", label: "UTC+07:00" },
  { value: "+08:00", label: "UTC+08:00 (SGT/CST)" },
  { value: "+09:00", label: "UTC+09:00 (JST/KST)" },
  { value: "+09:30", label: "UTC+09:30" },
  { value: "+10:00", label: "UTC+10:00 (AEST)" },
  { value: "+11:00", label: "UTC+11:00" },
  { value: "+12:00", label: "UTC+12:00" },
  { value: "+13:00", label: "UTC+13:00" },
  { value: "+14:00", label: "UTC+14:00" },
]);

function pad(n, width = 2) {
  return String(n).padStart(width, "0");
}

function isValidCalendarDate(year, month, day, hour, minute, second) {
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute &&
    probe.getUTCSeconds() === second
  );
}

/**
 * Returns the browser's current UTC offset in ISO 8601 format ("Z" or "±HH:MM").
 */
export function getLocalOffsetString(date = new Date()) {
  const offsetMinutes = -date.getTimezoneOffset();
  if (!Number.isFinite(offsetMinutes) || offsetMinutes === 0) return "Z";
  const sign = offsetMinutes > 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * Parses an ISO 8601 timezone offset ("Z" or "±HH:MM") into minutes relative to UTC.
 * Rejects offsets outside UTC-12:00 .. UTC+14:00.
 */
export function parseOffsetMinutes(rawOffset) {
  if (typeof rawOffset !== "string") return null;
  const trimmed = rawOffset.trim();
  if (!OFFSET_RE.test(trimmed)) return null;
  if (trimmed === "Z") return 0;
  const sign = trimmed[0] === "+" ? 1 : -1;
  const hours = Number(trimmed.slice(1, 3));
  const minutes = Number(trimmed.slice(4, 6));
  const total = sign * (hours * 60 + minutes);
  if (total < -12 * 60 || total > 14 * 60) return null;
  return total;
}

export function formatOffsetLabel(offset) {
  const trimmed = typeof offset === "string" ? offset.trim() : "";
  if (trimmed === "Z" || trimmed === "+00:00" || trimmed === "-00:00") {
    return "UTC";
  }
  if (parseOffsetMinutes(trimmed) === null) return trimmed || "Unknown TZ";
  return `UTC${trimmed}`;
}

export function getTimezoneOffsetOptions(extraOffset) {
  const list = [...COMMON_TIMEZONE_OFFSETS];
  const trimmed = typeof extraOffset === "string" ? extraOffset.trim() : "";
  if (
    trimmed &&
    parseOffsetMinutes(trimmed) !== null &&
    !list.some((opt) => opt.value === trimmed)
  ) {
    list.unshift({ value: trimmed, label: `UTC${trimmed}` });
  }
  return list;
}

/**
 * Combines a wall-clock datetime-local string ("YYYY-MM-DDTHH:mm") with an
 * explicit required timezone offset ("Z" or "±HH:MM") into an ISO 8601 instant.
 */
export function buildIsoWithOffset(localDateTime, offset) {
  const rawOffset = typeof offset === "string" ? offset.trim() : "";
  if (!rawOffset) {
    return { error: "Timezone offset is required (e.g. Z, +05:30, or -04:00)." };
  }
  if (parseOffsetMinutes(rawOffset) === null) {
    return { error: "Timezone offset must be Z or ±HH:MM between -12:00 and +14:00." };
  }

  const rawDateTime = typeof localDateTime === "string" ? localDateTime.trim() : "";
  if (!rawDateTime) {
    return { error: "Date and time are required." };
  }

  // If the caller supplied a full ISO string with an explicit offset, validate it directly.
  if (ISO_OFFSET_DATETIME_RE.test(rawDateTime)) {
    return parseTimezoneAwareDateTime(rawDateTime);
  }

  const match = LOCAL_DATETIME_RE.exec(rawDateTime);
  if (!match) {
    return { error: "Enter a valid date and time (YYYY-MM-DDTHH:mm)." };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  if (!isValidCalendarDate(year, month, day, hour, minute, second)) {
    return { error: "Enter a valid calendar date and time." };
  }

  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${pad(second)}${rawOffset}`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { error: "Enter a valid date and time with timezone offset." };
  }

  return { iso, date };
}

/**
 * Parses an ISO 8601 datetime string that MUST include an explicit timezone offset.
 */
export function parseTimezoneAwareDateTime(value) {
  if (typeof value !== "string") {
    return { error: "Date and time must include an explicit timezone offset." };
  }
  const trimmed = value.trim();
  const match = ISO_OFFSET_DATETIME_RE.exec(trimmed);
  if (!match) {
    return {
      error: "Date and time must be ISO 8601 with an explicit timezone offset (e.g. Z or +05:30).",
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const offset = match[8];

  if (parseOffsetMinutes(offset) === null) {
    return { error: "Timezone offset must be between -12:00 and +14:00." };
  }
  if (!isValidCalendarDate(year, month, day, hour, minute, second)) {
    return { error: "Enter a valid calendar date and time." };
  }

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    return { error: "Enter a valid ISO 8601 date and time." };
  }

  return { iso: trimmed, date };
}

/**
 * Formats an instant into a wall-clock "YYYY-MM-DDTHH:mm" string in the given offset.
 */
export function formatInstantForOffset(instant, offset = "Z") {
  if (!instant) return "";
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) return "";
  const offsetMinutes = parseOffsetMinutes(offset) ?? 0;
  const shifted = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(
    shifted.getUTCDate()
  )}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

export function formatDuration(start, end) {
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return "";
  }
  const totalMinutes = Math.round((endMs - startMs) / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

function formatShiftedDateTime(date, offsetMinutes, includeDate = true) {
  const shifted = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  const hours = pad(shifted.getUTCHours());
  const minutes = pad(shifted.getUTCMinutes());
  const timePart = `${hours}:${minutes}`;
  if (!includeDate) return timePart;
  return `${months[shifted.getUTCMonth()]} ${shifted.getUTCDate()}, ${shifted.getUTCFullYear()}, ${timePart}`;
}

/**
 * Formats a start–end time window deterministically in the chosen UTC offset.
 */
export function formatReservationWindow(start, end, offset = "Z") {
  const startDate = new Date(start);
  const endDate = new Date(end);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return "Invalid time range";
  }

  const resolvedOffset = parseOffsetMinutes(offset) !== null ? offset.trim() : "Z";
  const offsetMinutes = parseOffsetMinutes(resolvedOffset) ?? 0;
  const shiftedStart = new Date(startDate.getTime() + offsetMinutes * 60 * 1000);
  const shiftedEnd = new Date(endDate.getTime() + offsetMinutes * 60 * 1000);
  const sameDay =
    shiftedStart.getUTCFullYear() === shiftedEnd.getUTCFullYear() &&
    shiftedStart.getUTCMonth() === shiftedEnd.getUTCMonth() &&
    shiftedStart.getUTCDate() === shiftedEnd.getUTCDate();

  const startText = formatShiftedDateTime(startDate, offsetMinutes, true);
  const endText = formatShiftedDateTime(endDate, offsetMinutes, !sameDay);
  return `${startText} – ${endText} (${formatOffsetLabel(resolvedOffset)})`;
}

function normalizeResourceKey(value) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Splits a comma- or newline-separated resource string into trimmed,
 * NFKC-normalized, deduplicated entries.
 */
export function parseResourceList(raw) {
  if (Array.isArray(raw)) {
    raw = raw.join("\n");
  }
  if (typeof raw !== "string") return [];
  const seen = new Set();
  const items = [];
  for (const part of raw.split(/[,\n]/)) {
    const cleaned = part.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const key = normalizeResourceKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(cleaned);
  }
  return items;
}

export function isEventSchedulable(event) {
  if (!event) return false;
  return !INACTIVE_EVENT_STATUSES.has(event.status);
}

/**
 * Validates reservation form inputs against the backend Zod booking schema
 * and event window rules. Produces a strict payload with no extra keys.
 */
export function validateBookingInput(form = {}, event = null) {
  const errors = {};

  if (event && INACTIVE_EVENT_STATUSES.has(event.status)) {
    errors.form = `Cannot create reservations while the event is ${event.status}.`;
  }

  const venue = typeof form.venue === "string"
    ? form.venue.normalize("NFKC").replace(/\s+/g, " ").trim()
    : "";
  if (!venue) {
    errors.venue = "Venue is required.";
  } else if (venue.length > MAX_RESOURCE_LENGTH) {
    errors.venue = `Venue cannot exceed ${MAX_RESOURCE_LENGTH} characters.`;
  }

  const rawOffset = typeof form.timezoneOffset === "string" ? form.timezoneOffset.trim() : "";
  if (!rawOffset) {
    errors.timezoneOffset = "Timezone offset is required (e.g. Z, +05:30, or -04:00).";
  } else if (parseOffsetMinutes(rawOffset) === null) {
    errors.timezoneOffset = "Timezone offset must be Z or ±HH:MM between -12:00 and +14:00.";
  }

  const startResult = buildIsoWithOffset(form.start, rawOffset);
  if (startResult.error && !errors.timezoneOffset) {
    errors.start = startResult.error;
  } else if (startResult.error && !form.start) {
    errors.start = "Start date and time are required.";
  }

  const endResult = buildIsoWithOffset(form.end, rawOffset);
  if (endResult.error && !errors.timezoneOffset) {
    errors.end = endResult.error;
  } else if (endResult.error && !form.end) {
    errors.end = "End date and time are required.";
  }

  if (startResult.date && endResult.date) {
    const duration = endResult.date.getTime() - startResult.date.getTime();
    if (duration <= 0) {
      errors.end = "End time must be after the start time.";
    } else if (duration > MAX_DURATION_MS) {
      errors.end = "Reservation duration cannot exceed 24 hours.";
    }

    if (event?.eventStart && event?.eventEnd) {
      const eventStart = new Date(event.eventStart);
      const eventEnd = new Date(event.eventEnd);
      if (
        !Number.isNaN(eventStart.getTime()) &&
        !Number.isNaN(eventEnd.getTime())
      ) {
        if (startResult.date < eventStart) {
          errors.start = `Start time must be on or after the event start (${formatReservationWindow(
            eventStart,
            eventStart,
            rawOffset || "Z"
          ).split(" – ")[0]} ${formatOffsetLabel(rawOffset || "Z")}).`;
        }
        if (endResult.date > eventEnd) {
          errors.end = `End time must be on or before the event end (${formatReservationWindow(
            eventEnd,
            eventEnd,
            rawOffset || "Z"
          ).split(" – ")[0]} ${formatOffsetLabel(rawOffset || "Z")}).`;
        }
      }
    }
  }

  const speakers = parseResourceList(form.speakers);
  if (speakers.length > MAX_SPEAKERS) {
    errors.speakers = `You can assign at most ${MAX_SPEAKERS} speakers.`;
  } else if (speakers.some((s) => s.length > MAX_RESOURCE_LENGTH)) {
    errors.speakers = `Each speaker identifier must be at most ${MAX_RESOURCE_LENGTH} characters.`;
  }

  const resources = parseResourceList(form.resources);
  if (resources.length > MAX_RESOURCES) {
    errors.resources = `You can reserve at most ${MAX_RESOURCES} resources.`;
  } else if (resources.some((r) => r.length > MAX_RESOURCE_LENGTH)) {
    errors.resources = `Each resource identifier must be at most ${MAX_RESOURCE_LENGTH} characters.`;
  }

  const alternativeVenues = parseResourceList(form.alternativeVenues);
  if (alternativeVenues.length > MAX_ALTERNATIVE_VENUES) {
    errors.alternativeVenues = `You can list at most ${MAX_ALTERNATIVE_VENUES} alternative venues.`;
  } else if (alternativeVenues.some((v) => v.length > MAX_RESOURCE_LENGTH)) {
    errors.alternativeVenues = `Each alternative venue must be at most ${MAX_RESOURCE_LENGTH} characters.`;
  }

  const valid = Object.keys(errors).length === 0;
  return {
    valid,
    errors,
    payload: valid
      ? {
          start: startResult.iso,
          end: endResult.iso,
          venue,
          speakers,
          resources,
          alternativeVenues,
        }
      : null,
  };
}

/**
 * Classifies API errors from `/api/scheduling/event/:eventId` into structured
 * UI states without losing HTTP 409 advisory alternatives or 403 details.
 */
export function classifySchedulingError(
  error,
  fallbackMessage = "Unable to complete the scheduling request."
) {
  const status = error?.response?.status ?? null;
  const data = error?.response?.data;
  const serverMessage =
    typeof data?.message === "string" && data.message.trim()
      ? data.message.trim()
      : null;

  if (status === 409) {
    const rawAlts = Array.isArray(data?.alternatives) ? data.alternatives : [];
    const alternatives = rawAlts.filter(
      (alt) => alt && typeof alt.venue === "string" && alt.start && alt.end
    );
    return {
      kind: "conflict",
      status: 409,
      message:
        serverMessage ||
        "The requested venue, speaker, or resource is unavailable for this time window.",
      alternatives,
    };
  }

  if (status === 400) {
    return {
      kind: "validation",
      status: 400,
      message: serverMessage || "Invalid reservation request. Please review the form fields.",
      alternatives: [],
    };
  }

  if (status === 403) {
    return {
      kind: "forbidden",
      status: 403,
      message:
        serverMessage === "Forbidden" || !serverMessage
          ? "You do not have permission to manage resource scheduling for this event. Only the owning organizer or an administrator may access scheduling."
          : serverMessage,
      alternatives: [],
    };
  }

  if (status === 401) {
    return {
      kind: "unauthorized",
      status: 401,
      message: serverMessage || "Your session has expired. Please sign in again to manage scheduling.",
      alternatives: [],
    };
  }

  if (status === 404) {
    return {
      kind: "not_found",
      status: 404,
      message: serverMessage || "The requested event or reservation could not be found.",
      alternatives: [],
    };
  }

  return {
    kind: "server",
    status,
    message: serverMessage || error?.message || fallbackMessage,
    alternatives: [],
  };
}
