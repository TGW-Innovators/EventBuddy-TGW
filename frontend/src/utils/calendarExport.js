const UTC_DATE_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

function toUtcDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatUtc(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function formatUtcDate(value) {
  const date = toUtcDate(value);
  return date ? formatUtc(date) : null;
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function escapeText(value) {
  return String(value ?? "")
    .replace(/\r\n|\r|\n/g, "\n")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function slug(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "item";
}

function uidFor(eventId, kind, identifier) {
  return `${kind}-${slug(eventId)}-${slug(identifier)}@eventbuddy.local`;
}

function sequenceFor(value) {
  const date = toUtcDate(value);
  return date ? Math.floor(date.getTime() / 1000) : 0;
}

function foldLine(line) {
  const encoder = new TextEncoder();
  const chunks = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;

  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (currentBytes + bytes > limit) {
      chunks.push(current);
      current = chunks.length >= 1 ? " " : "";
      currentBytes = current ? 1 : 0;
      limit = 75;
    }
    current += character;
    currentBytes += bytes;
  }
  if (current) chunks.push(current);
  return chunks.join("\r\n");
}

function line(name, value) {
  return foldLine(`${name}:${escapeText(value)}`);
}

function utcLine(name, value) {
  return `${name}:${value}`;
}

function buildEventBlock({
  uid,
  dtstamp,
  sequence,
  updatedAt,
  start,
  end,
  summary,
  description,
  location,
  url,
}) {
  const lines = [
    "BEGIN:VEVENT",
    line("UID", uid),
    utcLine("DTSTAMP", dtstamp),
    utcLine("SEQUENCE", String(sequence)),
  ];
  if (updatedAt) lines.push(utcLine("LAST-MODIFIED", updatedAt));
  lines.push(utcLine("DTSTART", start), utcLine("DTEND", end));
  if (summary) lines.push(line("SUMMARY", summary));
  if (description) lines.push(line("DESCRIPTION", description));
  if (location) lines.push(line("LOCATION", location));
  if (url) lines.push(line("URL", url));
  lines.push("END:VEVENT");
  return lines;
}

function buildDeadlineBlock({
  uid,
  dtstamp,
  sequence,
  updatedAt,
  deadline,
  summary,
  description,
}) {
  const deadlineDate = toUtcDate(deadline);
  if (!deadlineDate) return [];
  const endDate = addMinutes(deadlineDate, 15);
  return buildEventBlock({
    uid,
    dtstamp,
    sequence,
    updatedAt,
    start: formatUtc(deadlineDate),
    end: formatUtc(endDate),
    summary,
    description,
  });
}

function buildRoundBlock(round, eventId, eventTitle, dtstamp) {
  const roundId = round?._id || round?.id || `${round?.order || 0}-${round?.name || "round"}`;
  const uid = uidFor(eventId, "round", roundId);
  const start = toUtcDate(round?.startDate);
  const end = toUtcDate(round?.endDate);
  const sequence = sequenceFor(round?.updatedAt);
  const updatedAt = formatUtcDate(round?.updatedAt);
  const summary = `${round?.name || "Round"} — ${eventTitle || "Event"}`;
  const description = round?.description || "";
  let startDate;
  let endDate;

  if (start && end) {
    startDate = start;
    endDate = end;
  } else if (start) {
    startDate = start;
    endDate = addMinutes(start, 60);
  } else if (end) {
    startDate = end;
    endDate = addMinutes(end, 15);
  } else {
    return [];
  }

  return buildEventBlock({
    uid,
    dtstamp,
    sequence,
    updatedAt,
    start: formatUtc(startDate),
    end: formatUtc(endDate),
    summary,
    description,
  });
}

export function buildEventCalendar({ event, rounds = [], now = new Date() }) {
  const eventId = event?._id || event?.id || "event";
  const eventTitle = event?.title || "Event";
  const dtstamp = formatUtc(toUtcDate(now) || new Date());
  const eventUpdatedAt = formatUtcDate(event?.updatedAt);
  const eventSequence = sequenceFor(event?.updatedAt);
  const blocks = [];

  const eventStart = toUtcDate(event?.eventStart);
  const eventEnd = toUtcDate(event?.eventEnd);
  if (eventStart && eventEnd) {
    blocks.push(...buildEventBlock({
      uid: uidFor(eventId, "event", "schedule"),
      dtstamp,
      sequence: eventSequence,
      updatedAt: eventUpdatedAt,
      start: formatUtc(eventStart),
      end: formatUtc(eventEnd),
      summary: eventTitle,
      description: event?.description || "",
      location: event?.location || "",
      url: event?.virtualLink || "",
    }));
  }

  blocks.push(...buildDeadlineBlock({
    uid: uidFor(eventId, "event", "submission-deadline"),
    dtstamp,
    sequence: eventSequence,
    updatedAt: eventUpdatedAt,
    deadline: event?.submissionDeadline,
    summary: `Submission deadline — ${eventTitle}`,
    description: event?.description || "",
  }));

  for (const round of Array.isArray(rounds) ? rounds : []) {
    blocks.push(...buildRoundBlock(round, eventId, eventTitle, dtstamp));
    blocks.push(...buildDeadlineBlock({
      uid: uidFor(eventId, "round", `${round?._id || round?.id || round?.order || "round"}-submission-deadline`),
      dtstamp,
      sequence: sequenceFor(round?.updatedAt),
      updatedAt: formatUtcDate(round?.updatedAt),
      deadline: round?.submissionDeadline,
      summary: `Submission deadline — ${round?.name || "Round"} — ${eventTitle}`,
      description: round?.description || "",
    }));
  }

  const contentLines = [
    "BEGIN:VCALENDAR",
    "PRODID:-//EventBuddy//Event Schedule//EN",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...blocks,
    "END:VCALENDAR",
  ];

  return `${contentLines.map((content) => foldLine(content)).join("\r\n")}\r\n`;
}

export function downloadEventCalendar({ event, rounds = [] }) {
  const calendar = buildEventCalendar({ event, rounds });
  const blob = new Blob([calendar], { type: "text/calendar;charset=utf-8" });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const filename = `${slug(event?.title || "event")}-schedule.ics`;
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
}

export function foldICalLine(lineValue) {
  return foldLine(lineValue);
}

export function escapeICalText(value) {
  return escapeText(value);
}

export function formatICalUtc(value) {
  return formatUtcDate(value);
}

export { UTC_DATE_PATTERN };
