"use strict";

/**
 * Pure helpers for the organizer event day check in workflow.
 *
 * Attendance is recorded per participant, not per registration. A solo
 * registration contributes its participant, and a team registration
 * contributes every accepted team member (the leader is stored as an
 * accepted member, so the leader is counted exactly once). Pending and
 * declined invitees never appear on the roster and cannot be checked in.
 */

const normalizeEmail = (value) => String(value || "").trim().toLowerCase();

const idString = (value) => {
  if (!value) return "";
  if (typeof value === "object") return String(value._id || value.id || "");
  return String(value);
};

const isObjectIdLike = (value) =>
  typeof value === "string" && /^[a-fA-F0-9]{24}$/.test(value.trim());

/**
 * Eligible attendees of one registration. Only registrations in the
 * registered state are eligible, so cancelled, pending, waitlisted and
 * offered registrations contribute nobody.
 */
function listAttendees(registration) {
  if (!registration || registration.status !== "registered") return [];

  if (registration.registrationType === "team") {
    const seen = new Set();
    const attendees = [];
    for (const member of registration.teamMembers || []) {
      if (member.status !== "accepted") continue;
      const email = normalizeEmail(member.email);
      const attendeeKey = idString(member._id) || email;
      if (!attendeeKey || seen.has(attendeeKey)) continue;
      seen.add(attendeeKey);
      attendees.push({
        attendeeKey,
        name: member.name || "",
        email,
        userId: idString(member.user) || null,
        source: "teamMember",
      });
    }
    return attendees;
  }

  const participant = registration.participant || {};
  const attendeeKey = idString(participant);
  if (!attendeeKey) return [];
  return [
    {
      attendeeKey,
      name: typeof participant === "object" ? participant.name || "" : "",
      email: typeof participant === "object" ? normalizeEmail(participant.email) : "",
      userId: attendeeKey,
      source: "participant",
    },
  ];
}

function findAttendee(registration, attendeeKey) {
  const key = String(attendeeKey || "").trim();
  if (!key) return null;
  return listAttendees(registration).find((a) => a.attendeeKey === key) || null;
}

function getCheckIn(registration, attendeeKey) {
  const key = String(attendeeKey || "").trim();
  return (registration?.checkIns || []).find((c) => c.attendeeKey === key) || null;
}

/**
 * Owner, platform admin, or an explicitly authorized check in volunteer
 * for this event. Volunteers match by user id or by email so an organizer
 * can authorize someone before that person first signs in.
 */
function isCheckInAuthorized(event, user) {
  if (!event || !user) return false;
  if (user.role === "admin") return true;
  if (idString(event.organizer) === idString(user._id || user.id)) return true;
  const userId = idString(user._id || user.id);
  const email = normalizeEmail(user.email);
  return (event.checkInVolunteers || []).some(
    (volunteer) =>
      (userId && idString(volunteer.user) === userId) ||
      (email && normalizeEmail(volunteer.email) === email)
  );
}

function isEventOwnerOrAdmin(event, user) {
  if (!event || !user) return false;
  return (
    user.role === "admin" ||
    idString(event.organizer) === idString(user._id || user.id)
  );
}

/**
 * Atomic update used for check in. The filter rechecks, inside the same
 * single document update, that the registration is still registered, the
 * attendee is still eligible, and no check in exists yet for this
 * attendee. Concurrent requests therefore produce exactly one record and
 * the first actor and time win. A request that matches nothing is either
 * an idempotent repeat or an attendee who stopped being eligible, which
 * the caller distinguishes by reloading the registration.
 */
function buildCheckInUpdate({ registrationId, eventId, attendee, actorId, now }) {
  const eligibility =
    attendee.source === "teamMember"
      ? {
          teamMembers: {
            $elemMatch: { _id: attendee.attendeeKey, status: "accepted" },
          },
        }
      : { participant: attendee.attendeeKey };

  return {
    filter: {
      _id: registrationId,
      event: eventId,
      status: "registered",
      "checkIns.attendeeKey": { $ne: attendee.attendeeKey },
      ...eligibility,
    },
    update: {
      $push: {
        checkIns: {
          attendeeKey: attendee.attendeeKey,
          name: attendee.name || "",
          email: attendee.email || "",
          checkedInAt: now,
          checkedInBy: actorId,
        },
      },
    },
  };
}

function buildUndoUpdate({ registrationId, eventId, attendeeKey }) {
  return {
    filter: { _id: registrationId, event: eventId },
    update: { $pull: { checkIns: { attendeeKey: String(attendeeKey).trim() } } },
  };
}

const ROSTER_STATUSES = ["all", "checked-in", "not-checked-in"];

function buildRoster(registrations, { status = "all" } = {}) {
  const rows = [];
  for (const registration of registrations || []) {
    for (const attendee of listAttendees(registration)) {
      const checkIn = getCheckIn(registration, attendee.attendeeKey);
      const row = {
        registrationId: idString(registration._id),
        attendeeKey: attendee.attendeeKey,
        name: attendee.name,
        email: attendee.email,
        registrationType: registration.registrationType || "solo",
        teamName: registration.teamName || "",
        registrationStatus: registration.status,
        checkedIn: Boolean(checkIn),
        checkedInAt: checkIn ? checkIn.checkedInAt : null,
        checkedInBy: checkIn ? idString(checkIn.checkedInBy) || null : null,
      };
      if (status === "checked-in" && !row.checkedIn) continue;
      if (status === "not-checked-in" && row.checkedIn) continue;
      rows.push(row);
    }
  }
  rows.sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.email.localeCompare(b.email) ||
      a.attendeeKey.localeCompare(b.attendeeKey)
  );
  return rows;
}

function paginateRows(rows, { page = 1, limit = 20 } = {}) {
  const totalCount = rows.length;
  const totalPages = Math.ceil(totalCount / limit);
  const skip = (page - 1) * limit;
  return {
    rows: page > totalPages ? [] : rows.slice(skip, skip + limit),
    totalCount,
    totalPages,
    currentPage: page,
    limit,
    hasMore: page < totalPages,
  };
}

// Prefix formula like values so spreadsheet applications treat
// participant supplied text as text, matching the form export behaviour.

/**
 * Database level roster pipeline. Attendees are expanded, filtered,
 * sorted and paginated inside MongoDB, so a roster request never loads
 * every registration for the event into Node.js memory. The facet also
 * returns the unfiltered summary and the filtered count in one query.
 */
function rosterAttendeeStages(eventId) {
  const teamAttendees = {
    $map: {
      input: {
        $filter: {
          input: { $ifNull: ["$teamMembers", []] },
          as: "member",
          cond: { $eq: ["$$member.status", "accepted"] },
        },
      },
      as: "member",
      in: {
        attendeeKey: {
          $cond: [
            { $ifNull: ["$$member._id", false] },
            { $toString: "$$member._id" },
            { $toLower: { $trim: { input: { $ifNull: ["$$member.email", ""] } } } },
          ],
        },
        name: { $ifNull: ["$$member.name", ""] },
        email: { $toLower: { $trim: { input: { $ifNull: ["$$member.email", ""] } } } },
      },
    },
  };
  const dedupedTeamAttendees = {
    $reduce: {
      input: {
        $filter: {
          input: teamAttendees,
          as: "attendee",
          cond: { $ne: ["$$attendee.attendeeKey", ""] },
        },
      },
      initialValue: [],
      in: {
        $cond: [
          { $in: ["$$this.attendeeKey", "$$value.attendeeKey"] },
          "$$value",
          { $concatArrays: ["$$value", ["$$this"]] },
        ],
      },
    },
  };
  return [
    { $match: { event: eventId, status: "registered" } },
    {
      $lookup: {
        from: "users",
        localField: "participant",
        foreignField: "_id",
        as: "participantDoc",
      },
    },
    {
      $addFields: {
        attendees: {
          $cond: [
            { $eq: ["$registrationType", "team"] },
            dedupedTeamAttendees,
            {
              $cond: [
                { $ifNull: ["$participant", false] },
                [
                  {
                    attendeeKey: { $toString: "$participant" },
                    name: { $ifNull: [{ $arrayElemAt: ["$participantDoc.name", 0] }, ""] },
                    email: {
                      $toLower: {
                        $trim: {
                          input: { $ifNull: [{ $arrayElemAt: ["$participantDoc.email", 0] }, ""] },
                        },
                      },
                    },
                  },
                ],
                [],
              ],
            },
          ],
        },
      },
    },
    { $unwind: "$attendees" },
    {
      $addFields: {
        checkInRecord: {
          $arrayElemAt: [
            {
              $filter: {
                input: { $ifNull: ["$checkIns", []] },
                as: "record",
                cond: { $eq: ["$$record.attendeeKey", "$attendees.attendeeKey"] },
              },
            },
            0,
          ],
        },
      },
    },
    {
      $project: {
        _id: 0,
        registrationId: { $toString: "$_id" },
        attendeeKey: "$attendees.attendeeKey",
        name: "$attendees.name",
        email: "$attendees.email",
        registrationType: { $ifNull: ["$registrationType", "solo"] },
        teamName: { $ifNull: ["$teamName", ""] },
        registrationStatus: "$status",
        checkedIn: { $cond: [{ $ifNull: ["$checkInRecord", false] }, true, false] },
        checkedInAt: { $ifNull: ["$checkInRecord.checkedInAt", null] },
        checkedInBy: {
          $cond: [
            { $ifNull: ["$checkInRecord.checkedInBy", false] },
            { $toString: "$checkInRecord.checkedInBy" },
            null,
          ],
        },
      },
    },
  ];
}

function rosterStatusMatch(status) {
  if (status === "checked-in") return [{ $match: { checkedIn: true } }];
  if (status === "not-checked-in") return [{ $match: { checkedIn: false } }];
  return [];
}

const ROSTER_SORT = { name: 1, email: 1, attendeeKey: 1 };

function buildRosterPipeline(eventId, { status = "all", page = 1, limit = 20 } = {}) {
  const skip = Math.max(0, (page - 1) * limit);
  return [
    ...rosterAttendeeStages(eventId),
    {
      $facet: {
        rows: [
          ...rosterStatusMatch(status),
          { $sort: ROSTER_SORT },
          { $skip: skip },
          { $limit: limit },
        ],
        filteredCount: [...rosterStatusMatch(status), { $count: "count" }],
        summary: [
          {
            $group: {
              _id: null,
              totalAttendees: { $sum: 1 },
              checkedIn: { $sum: { $cond: ["$checkedIn", 1, 0] } },
            },
          },
        ],
      },
    },
  ];
}

function buildRosterExportPipeline(eventId, { status = "all" } = {}) {
  return [
    ...rosterAttendeeStages(eventId),
    ...rosterStatusMatch(status),
    { $sort: ROSTER_SORT },
  ];
}

function formatRosterPage(facetResult = {}, { page = 1, limit = 20 } = {}) {
  const totalCount = facetResult.filteredCount?.[0]?.count || 0;
  const totalPages = Math.ceil(totalCount / limit);
  const summaryRow = facetResult.summary?.[0] || {};
  const totalAttendees = summaryRow.totalAttendees || 0;
  const checkedIn = summaryRow.checkedIn || 0;
  return {
    rows: page > totalPages && totalCount > 0 ? [] : facetResult.rows || [],
    summary: {
      totalAttendees,
      checkedIn,
      notCheckedIn: totalAttendees - checkedIn,
    },
    totalCount,
    totalPages,
    currentPage: page,
    limit,
    hasMore: page < totalPages,
  };
}

const sanitizeCsvValue = (value) => {
  const text = value === undefined || value === null ? "" : String(value);
  return /^[\s\uFEFF]*[=+\-@]/u.test(text) ? "'" + text : text;
};

const csvCell = (value) => `"${sanitizeCsvValue(value).replace(/"/g, '""')}"`;

const csvDate = (value) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
};

const ROSTER_CSV_HEADER = [
  "Name", "Email", "Registration Type", "Team Name", "Registration Status",
  "Checked In", "Checked In At", "Checked In By", "Registration ID", "Attendee Key",
];

function rosterRowToCsvLine(row) {
  return [
    row.name, row.email, row.registrationType, row.teamName,
    row.registrationStatus, row.checkedIn ? "yes" : "no",
    csvDate(row.checkedInAt), row.checkedInBy || "",
    row.registrationId, row.attendeeKey,
  ].map(csvCell).join(",");
}

function rosterToCsv(rows) {
  const header = [
    "Name",
    "Email",
    "Registration Type",
    "Team Name",
    "Registration Status",
    "Checked In",
    "Checked In At",
    "Checked In By",
    "Registration ID",
    "Attendee Key",
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows || []) {
    lines.push(
      [
        row.name,
        row.email,
        row.registrationType,
        row.teamName,
        row.registrationStatus,
        row.checkedIn ? "yes" : "no",
        csvDate(row.checkedInAt),
        row.checkedInBy || "",
        row.registrationId,
        row.attendeeKey,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return lines.join("\r\n") + "\r\n";
}

module.exports = {
  normalizeEmail,
  isObjectIdLike,
  listAttendees,
  findAttendee,
  getCheckIn,
  isCheckInAuthorized,
  isEventOwnerOrAdmin,
  buildCheckInUpdate,
  buildUndoUpdate,
  buildRoster,
  paginateRows,
  buildRosterPipeline,
  buildRosterExportPipeline,
  formatRosterPage,
  ROSTER_CSV_HEADER,
  rosterRowToCsvLine,
  rosterToCsv,
  ROSTER_STATUSES,
};
