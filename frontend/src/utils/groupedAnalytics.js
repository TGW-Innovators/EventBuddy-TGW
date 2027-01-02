// Normalizes the grouped submission analytics from
// GET /submissions/event/:eventId/analytics into table sections for the
// organizer dashboard. Older responses without the grouped fields, and
// malformed rows, degrade to empty sections instead of breaking the page.

function normalizeRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === "object")
    .map((row) => ({
      id: row.id ?? null,
      name: typeof row.name === "string" && row.name ? row.name : "Unassigned",
      total: Number(row.total) || 0,
      screened: Number(row.screened) || 0,
      shortlisted: Number(row.shortlisted) || 0,
      avgScore: Number(row.avgScore) || 0,
      minScore: typeof row.minScore === "number" ? row.minScore : null,
      maxScore: typeof row.maxScore === "number" ? row.maxScore : null,
    }));
}

export function groupedAnalyticsSections(analytics) {
  return [
    { key: "round", title: "Submissions by Round", rows: normalizeRows(analytics?.groupedByRound) },
    { key: "track", title: "Submissions by Track", rows: normalizeRows(analytics?.groupedByTrack) },
  ].filter((section) => section.rows.length > 0);
}

export function scoreRangeLabel(row) {
  if (row.minScore === null || row.maxScore === null) return "No scores yet";
  return row.minScore === row.maxScore ? `${row.minScore}` : `${row.minScore} to ${row.maxScore}`;
}
