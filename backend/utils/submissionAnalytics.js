const SCORE_BUCKET_KEYS = ["0-20", "21-40", "41-60", "61-80", "81-100"];

const UNASSIGNED_NAME = "Unassigned";

function isScored(submission) {
  return typeof submission?.aiScore === "number" && Number.isFinite(submission.aiScore);
}

function groupIdentity(value, nameById) {
  if (value && typeof value === "object") {
    const id = value._id ? String(value._id) : null;
    const name = typeof value.name === "string" && value.name.trim() ? value.name : null;
    if (name) return { id, name };
    if (id && nameById?.get(id)) return { id, name: nameById.get(id) };
    return { id: null, name: UNASSIGNED_NAME };
  }
  if (typeof value === "string" && value) {
    const name = nameById?.get(value);
    return name ? { id: value, name } : { id: null, name: UNASSIGNED_NAME };
  }
  return { id: null, name: UNASSIGNED_NAME };
}

function emptyGroup(id, name) {
  return {
    id,
    name,
    total: 0,
    screened: 0,
    shortlisted: 0,
    scoredCount: 0,
    avgScore: 0,
    minScore: null,
    maxScore: null,
  };
}

// submissions: array of submission documents (plain objects work too).
// key: "round" or "track". nameById: optional Map of id to display name
// for submissions whose round or track is a bare id rather than populated.
function groupSubmissions(submissions, key, nameById) {
  const groups = new Map();
  const scoreSums = new Map();

  for (const submission of submissions || []) {
    const { id, name } = groupIdentity(submission?.[key], nameById);
    const mapKey = id || UNASSIGNED_NAME;
    if (!groups.has(mapKey)) {
      groups.set(mapKey, emptyGroup(id, name));
      scoreSums.set(mapKey, 0);
    }
    const group = groups.get(mapKey);
    group.total += 1;
    if (submission?.shortlistStatus === "shortlisted") group.shortlisted += 1;
    if (isScored(submission)) {
      group.screened += 1;
      group.scoredCount += 1;
      scoreSums.set(mapKey, scoreSums.get(mapKey) + submission.aiScore);
      group.minScore = group.minScore === null ? submission.aiScore : Math.min(group.minScore, submission.aiScore);
      group.maxScore = group.maxScore === null ? submission.aiScore : Math.max(group.maxScore, submission.aiScore);
    }
  }

  const result = [...groups.entries()].map(([mapKey, group]) => ({
    ...group,
    avgScore: group.scoredCount ? Math.round(scoreSums.get(mapKey) / group.scoredCount) : 0,
  }));

  // Largest groups first, ties by name, with Unassigned always last so the
  // ordering stays stable as counts change.
  result.sort((a, b) => {
    if ((a.id === null) !== (b.id === null)) return a.id === null ? 1 : -1;
    if (b.total !== a.total) return b.total - a.total;
    return a.name.localeCompare(b.name);
  });
  return result;
}

/**
 * Returns the 14 UTC YYYY-MM-DD date keys ending on `now` and the UTC start Date.
 */
function build14DayWindow(now = new Date()) {
  const keys = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() - i);
    keys.push(d.toISOString().split("T")[0]);
  }
  const windowStart = new Date(`${keys[0]}T00:00:00.000Z`);
  return { keys, windowStart };
}


function groupedFacet(field, nameField, validScoreCondition) {
  const hasName = {
    $and: [
      { $ne: [`$${nameField}`, null] },
      { $ne: [{ $trim: { input: `$${nameField}` } }, ""] },
    ],
  };
  return [
    {
      $group: {
        _id: {
          id: { $cond: [hasName, `$${field}`, null] },
          name: { $cond: [hasName, `$${nameField}`, UNASSIGNED_NAME] },
        },
        total: { $sum: 1 },
        screened: { $sum: { $cond: [validScoreCondition, 1, 0] } },
        shortlisted: {
          $sum: { $cond: [{ $eq: ["$shortlistStatus", "shortlisted"] }, 1, 0] },
        },
        scoreSum: { $sum: { $cond: [validScoreCondition, "$aiScore", 0] } },
        minScore: { $min: { $cond: [validScoreCondition, "$aiScore", null] } },
        maxScore: { $max: { $cond: [validScoreCondition, "$aiScore", null] } },
      },
    },
  ];
}

function formatGrouped(rows = []) {
  const result = (rows || []).map((row) => {
    const screened = row.screened || 0;
    return {
      id: row._id?.id ? String(row._id.id) : null,
      name: row._id?.name || UNASSIGNED_NAME,
      total: row.total || 0,
      screened,
      shortlisted: row.shortlisted || 0,
      scoredCount: screened,
      avgScore: screened ? Math.round((row.scoreSum || 0) / screened) : 0,
      minScore: screened ? row.minScore ?? null : null,
      maxScore: screened ? row.maxScore ?? null : null,
    };
  });
  result.sort((a, b) => {
    if ((a.id === null) !== (b.id === null)) return a.id === null ? 1 : -1;
    if (b.total !== a.total) return b.total - a.total;
    return a.name.localeCompare(b.name);
  });
  return result;
}

/**
 * Builds the MongoDB aggregation pipeline for event submission analytics.
 * Computes totals, 14-day trend, status breakdown, and score buckets inside
 * MongoDB without hydrating submission documents into Node.js memory.
 */
function buildSubmissionAnalyticsPipeline(eventId, now = new Date()) {
  const { windowStart } = build14DayWindow(now);
  const validScoreCondition = {
    $and: [
      { $ne: ["$aiScore", null] },
      { $isNumber: "$aiScore" },
      { $gte: ["$aiScore", 0] },
      { $lte: ["$aiScore", 100] },
    ],
  };

  return [
    { $match: { event: eventId } },
    {
      $lookup: {
        from: "rounds",
        localField: "round",
        foreignField: "_id",
        as: "roundDoc",
      },
    },
    {
      $lookup: {
        from: "tracks",
        localField: "track",
        foreignField: "_id",
        as: "trackDoc",
      },
    },
    {
      $addFields: {
        roundName: { $ifNull: [{ $arrayElemAt: ["$roundDoc.name", 0] }, null] },
        trackName: { $ifNull: [{ $arrayElemAt: ["$trackDoc.name", 0] }, null] },
      },
    },
    {
      $facet: {
        groupedByRound: groupedFacet("round", "roundName", validScoreCondition),
        groupedByTrack: groupedFacet("track", "trackName", validScoreCondition),
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              screened: {
                $sum: { $cond: [validScoreCondition, 1, 0] },
              },
              shortlisted: {
                $sum: {
                  $cond: [{ $eq: ["$shortlistStatus", "shortlisted"] }, 1, 0],
                },
              },
              scoreSum: {
                $sum: { $cond: [validScoreCondition, "$aiScore", 0] },
              },
            },
          },
        ],
        dailyTrend: [
          {
            $match: {
              createdAt: { $gte: windowStart, $type: "date" },
            },
          },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: "%Y-%m-%d",
                  date: "$createdAt",
                  timezone: "UTC",
                },
              },
              count: { $sum: 1 },
            },
          },
        ],
        statusBreakdown: [
          {
            $group: {
              _id: { $ifNull: ["$status", "unknown"] },
              count: { $sum: 1 },
            },
          },
        ],
        scoreBuckets: [
          {
            $match: {
              $expr: validScoreCondition,
            },
          },
          {
            $group: {
              _id: {
                $switch: {
                  branches: [
                    { case: { $lte: ["$aiScore", 20] }, then: "0-20" },
                    { case: { $lte: ["$aiScore", 40] }, then: "21-40" },
                    { case: { $lte: ["$aiScore", 60] }, then: "41-60" },
                    { case: { $lte: ["$aiScore", 80] }, then: "61-80" },
                  ],
                  default: "81-100",
                },
              },
              count: { $sum: 1 },
            },
          },
        ],
      },
    },
  ];
}

/**
 * Formats the `$facet` aggregation output into the analytics response shape.
 */
function formatSubmissionAnalytics(facetResult = {}, now = new Date()) {
  const { keys } = build14DayWindow(now);
  const totalsRow = Array.isArray(facetResult.totals) ? facetResult.totals[0] : null;

  const total = totalsRow?.total || 0;
  const screened = totalsRow?.screened || 0;
  const shortlisted = totalsRow?.shortlisted || 0;
  const scoreSum = totalsRow?.scoreSum || 0;
  const avgScore = screened > 0 ? Math.round(scoreSum / screened) : 0;

  const dailyMap = Object.fromEntries(keys.map((key) => [key, 0]));
  for (const row of facetResult.dailyTrend || []) {
    if (row?._id && Object.prototype.hasOwnProperty.call(dailyMap, row._id)) {
      dailyMap[row._id] = row.count || 0;
    }
  }
  const dailyTrend = keys.map((date) => ({ date, count: dailyMap[date] }));

  const statusBreakdown = {};
  for (const row of facetResult.statusBreakdown || []) {
    if (row?._id) {
      statusBreakdown[row._id] = row.count || 0;
    }
  }

  const scoreBuckets = Object.fromEntries(SCORE_BUCKET_KEYS.map((k) => [k, 0]));
  for (const row of facetResult.scoreBuckets || []) {
    if (row?._id && Object.prototype.hasOwnProperty.call(scoreBuckets, row._id)) {
      scoreBuckets[row._id] = row.count || 0;
    }
  }

  return {
    total,
    screened,
    shortlisted,
    avgScore,
    dailyTrend,
    statusBreakdown,
    scoreBuckets,
    groupedByRound: formatGrouped(facetResult.groupedByRound),
    groupedByTrack: formatGrouped(facetResult.groupedByTrack),
  };
}

/**
 * Deterministic reference calculation used to verify aggregation parity.
 */
function computeSubmissionAnalyticsReference(submissions = [], now = new Date()) {
  const { keys } = build14DayWindow(now);
  const dailyMap = Object.fromEntries(keys.map((key) => [key, 0]));
  const statusBreakdown = {};
  const scoreBuckets = Object.fromEntries(SCORE_BUCKET_KEYS.map((k) => [k, 0]));

  let total = 0;
  let screened = 0;
  let shortlisted = 0;
  let scoreSum = 0;

  for (const s of submissions) {
    if (!s) continue;
    total += 1;

    const statusKey = s.status || "unknown";
    statusBreakdown[statusKey] = (statusBreakdown[statusKey] || 0) + 1;

    if (s.shortlistStatus === "shortlisted") {
      shortlisted += 1;
    }

    if (s.createdAt !== null && s.createdAt !== undefined) {
      const created = s.createdAt instanceof Date ? s.createdAt : new Date(s.createdAt);
      if (!Number.isNaN(created.getTime())) {
        const key = created.toISOString().split("T")[0];
        if (Object.prototype.hasOwnProperty.call(dailyMap, key)) {
          dailyMap[key] += 1;
        }
      }
    }

    if (
      typeof s.aiScore === "number" &&
      Number.isFinite(s.aiScore) &&
      s.aiScore >= 0 &&
      s.aiScore <= 100
    ) {
      screened += 1;
      scoreSum += s.aiScore;
      if (s.aiScore <= 20) scoreBuckets["0-20"] += 1;
      else if (s.aiScore <= 40) scoreBuckets["21-40"] += 1;
      else if (s.aiScore <= 60) scoreBuckets["41-60"] += 1;
      else if (s.aiScore <= 80) scoreBuckets["61-80"] += 1;
      else scoreBuckets["81-100"] += 1;
    }
  }

  const groupedInput = (submissions || []).filter(Boolean).map((s) => ({
    ...s,
    aiScore:
      typeof s.aiScore === "number" && s.aiScore >= 0 && s.aiScore <= 100
        ? s.aiScore
        : null,
  }));
  return {
    total,
    screened,
    shortlisted,
    avgScore: screened > 0 ? Math.round(scoreSum / screened) : 0,
    dailyTrend: keys.map((date) => ({ date, count: dailyMap[date] })),
    statusBreakdown,
    scoreBuckets,
    groupedByRound: groupSubmissions(groupedInput, "round"),
    groupedByTrack: groupSubmissions(groupedInput, "track"),
  };
}

module.exports = {
  groupSubmissions,
  isScored,
  UNASSIGNED_NAME,
  formatGrouped,
  build14DayWindow,
  buildSubmissionAnalyticsPipeline,
  formatSubmissionAnalytics,
  computeSubmissionAnalyticsReference,
};
