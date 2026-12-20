const { z } = require("zod");
const resource = z.string().trim().min(1).max(120).transform(v => v.normalize("NFKC").toLowerCase().replace(/\s+/g, " "));
const date = z.string().datetime({ offset: true }).transform(v => new Date(v));
const bookingSchema = z.object({
  start: date, end: date, venue: resource,
  speakers: z.array(resource).max(30).default([]),
  resources: z.array(resource).max(30).default([]),
  alternativeVenues: z.array(resource).max(10).default([]),
}).strict().refine(v => v.end > v.start && v.end - v.start <= 86400000, "Duration must be positive and at most 24 hours");
function keys(b) {
  return [...new Set(["venue:" + b.venue, ...b.speakers.map(v => "speaker:" + v), ...b.resources.map(v => "resource:" + v)])].sort();
}
function intervalsOverlap(a, b) {
  return a.start < b.end && b.start < a.end;
}
function conflicts(candidate, bookings) {
  const requested = new Set(keys(candidate));
  return bookings.some(b => intervalsOverlap(candidate, b) && b.keys.some(k => requested.has(k)));
}
function suggestAlternatives(candidate, bookings, eventEnd, limit = 5) {
  const result = [];
  const duration = candidate.end - candidate.start;
  for (let step = 0; step <= 96 && result.length < limit; step++) {
    for (const venue of new Set([candidate.venue, ...candidate.alternativeVenues])) {
      const start = new Date(+candidate.start + step * 900000);
      const end = new Date(+start + duration);
      if (end > eventEnd || (step === 0 && venue === candidate.venue)) continue;
      const option = { ...candidate, venue, start, end };
      if (!conflicts(option, bookings)) result.push({ venue, start, end });
      if (result.length === limit) break;
    }
  }
  return result;
}
module.exports = { bookingSchema, keys, intervalsOverlap, conflicts, suggestAlternatives };
