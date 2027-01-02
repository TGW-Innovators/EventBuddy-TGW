const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const {
  listAttendees,
  findAttendee,
  isCheckInAuthorized,
  isEventOwnerOrAdmin,
  buildCheckInUpdate,
  buildUndoUpdate,
  buildRoster,
  paginateRows,
  rosterToCsv,
} = require("../utils/checkIn");

const soloRegistration = {
  _id: "reg-solo",
  event: "evt-1",
  registrationType: "solo",
  status: "registered",
  participant: { _id: "user-solo", name: "Solo Person", email: "Solo@Example.test" },
  teamMembers: [],
  checkIns: [],
};

const teamRegistration = {
  _id: "reg-team",
  event: "evt-1",
  registrationType: "team",
  teamName: "Team One",
  status: "registered",
  participant: { _id: "user-leader", name: "Leader", email: "leader@example.test" },
  teamMembers: [
    {
      _id: "member-leader",
      name: "Leader",
      email: "leader@example.test",
      status: "accepted",
      user: "user-leader",
    },
    {
      _id: "member-two",
      name: "Second",
      email: "second@example.test",
      status: "accepted",
      user: "user-two",
    },
    {
      _id: "member-pending",
      name: "Pending",
      email: "pending@example.test",
      status: "pending",
      user: null,
    },
    {
      _id: "member-declined",
      name: "Declined",
      email: "declined@example.test",
      status: "declined",
      user: null,
    },
  ],
  checkIns: [
    {
      attendeeKey: "member-two",
      name: "Second",
      email: "second@example.test",
      checkedInAt: new Date("2027-01-02T09:00:00Z"),
      checkedInBy: "user-volunteer",
    },
  ],
};

describe("check in attendees", () => {
  test("solo registration contributes its participant once", () => {
    const attendees = listAttendees(soloRegistration);
    assert.equal(attendees.length, 1);
    assert.equal(attendees[0].attendeeKey, "user-solo");
    assert.equal(attendees[0].email, "solo@example.test");
    assert.equal(attendees[0].source, "participant");
  });

  test("team registration contributes accepted members only, leader once", () => {
    const attendees = listAttendees(teamRegistration);
    assert.deepEqual(
      attendees.map((a) => a.attendeeKey),
      ["member-leader", "member-two"]
    );
  });

  test("pending and declined invitees cannot be found for check in", () => {
    assert.equal(findAttendee(teamRegistration, "member-pending"), null);
    assert.equal(findAttendee(teamRegistration, "member-declined"), null);
    assert.equal(findAttendee(teamRegistration, "member-two").name, "Second");
  });

  test("cancelled and other unconfirmed registrations contribute nobody", () => {
    for (const status of ["cancelled", "pending", "waitlisted", "offered"]) {
      assert.deepEqual(listAttendees({ ...soloRegistration, status }), []);
      assert.deepEqual(listAttendees({ ...teamRegistration, status }), []);
    }
  });
});

describe("check in authorization", () => {
  const event = {
    organizer: "user-owner",
    checkInVolunteers: [
      { user: "user-volunteer", email: "volunteer@example.test", name: "Vol" },
      { user: null, email: "door@example.test", name: "Door" },
    ],
  };

  test("owner and platform admin are authorized", () => {
    assert.equal(
      isCheckInAuthorized(event, { _id: "user-owner", role: "organizer" }),
      true
    );
    assert.equal(
      isCheckInAuthorized(event, { _id: "user-admin", role: "admin" }),
      true
    );
  });

  test("explicit volunteers match by user id or email", () => {
    assert.equal(
      isCheckInAuthorized(event, { _id: "user-volunteer", role: "participant" }),
      true
    );
    assert.equal(
      isCheckInAuthorized(event, {
        _id: "user-new",
        role: "participant",
        email: "Door@Example.test",
      }),
      true
    );
  });

  test("other organizers and participants are rejected", () => {
    assert.equal(
      isCheckInAuthorized(event, { _id: "user-other", role: "organizer" }),
      false
    );
    assert.equal(
      isCheckInAuthorized(event, {
        _id: "user-solo",
        role: "participant",
        email: "solo@example.test",
      }),
      false
    );
    assert.equal(isCheckInAuthorized(event, null), false);
  });

  test("volunteers cannot manage the volunteer list", () => {
    assert.equal(
      isEventOwnerOrAdmin(event, { _id: "user-volunteer", role: "participant" }),
      false
    );
    assert.equal(
      isEventOwnerOrAdmin(event, { _id: "user-owner", role: "organizer" }),
      true
    );
  });
});

describe("atomic check in update", () => {
  const now = new Date("2027-01-02T10:00:00Z");

  test("team update rechecks accepted status and absence of a prior check in", () => {
    const attendee = findAttendee(teamRegistration, "member-leader");
    const { filter, update } = buildCheckInUpdate({
      registrationId: "reg-team",
      eventId: "evt-1",
      attendee,
      actorId: "user-volunteer",
      now,
    });

    assert.equal(filter.status, "registered");
    assert.deepEqual(filter["checkIns.attendeeKey"], { $ne: "member-leader" });
    assert.deepEqual(filter.teamMembers, {
      $elemMatch: { _id: "member-leader", status: "accepted" },
    });
    assert.equal(update.$push.checkIns.checkedInBy, "user-volunteer");
    assert.equal(update.$push.checkIns.checkedInAt, now);
  });

  test("solo update pins the participant and registered status", () => {
    const attendee = findAttendee(soloRegistration, "user-solo");
    const { filter } = buildCheckInUpdate({
      registrationId: "reg-solo",
      eventId: "evt-1",
      attendee,
      actorId: "user-owner",
      now,
    });
    assert.equal(filter.participant, "user-solo");
    assert.equal(filter.event, "evt-1");
  });

  test("concurrent repeats resolve to one record with the first actor kept", () => {
    // Simulate the single document atomic filter: the first request pushes,
    // the second request filter no longer matches because the key exists.
    const registration = { ...soloRegistration, checkIns: [] };
    const attendee = findAttendee(registration, "user-solo");
    const attempt = (actorId) => {
      const { filter, update } = buildCheckInUpdate({
        registrationId: registration._id,
        eventId: "evt-1",
        attendee,
        actorId,
        now,
      });
      const alreadyPresent = registration.checkIns.some(
        (c) => c.attendeeKey === filter["checkIns.attendeeKey"].$ne
      );
      if (alreadyPresent) return false;
      registration.checkIns.push(update.$push.checkIns);
      return true;
    };

    assert.equal(attempt("user-owner"), true);
    assert.equal(attempt("user-volunteer"), false);
    assert.equal(registration.checkIns.length, 1);
    assert.equal(registration.checkIns[0].checkedInBy, "user-owner");
  });

  test("undo pulls only the named attendee and stays scoped to the event", () => {
    const { filter, update } = buildUndoUpdate({
      registrationId: "reg-team",
      eventId: "evt-1",
      attendeeKey: "member-two",
    });
    assert.deepEqual(filter, { _id: "reg-team", event: "evt-1" });
    assert.deepEqual(update, {
      $pull: { checkIns: { attendeeKey: "member-two" } },
    });
  });
});

describe("check in roster and export", () => {
  const registrations = [soloRegistration, teamRegistration];

  test("roster lists every eligible attendee with attendance status", () => {
    const rows = buildRoster(registrations);
    assert.equal(rows.length, 3);
    const second = rows.find((row) => row.attendeeKey === "member-two");
    assert.equal(second.checkedIn, true);
    assert.equal(second.checkedInBy, "user-volunteer");
    assert.equal(second.teamName, "Team One");
  });

  test("checked in and not checked in filters partition the roster", () => {
    const checkedIn = buildRoster(registrations, { status: "checked-in" });
    const notCheckedIn = buildRoster(registrations, {
      status: "not-checked-in",
    });
    assert.deepEqual(
      checkedIn.map((row) => row.attendeeKey),
      ["member-two"]
    );
    assert.equal(notCheckedIn.length, 2);
    assert.equal(checkedIn.length + notCheckedIn.length, 3);
  });

  test("pagination reports totals and an empty page past the end", () => {
    const rows = buildRoster(registrations);
    const first = paginateRows(rows, { page: 1, limit: 2 });
    assert.equal(first.rows.length, 2);
    assert.equal(first.totalCount, 3);
    assert.equal(first.totalPages, 2);
    assert.equal(first.hasMore, true);

    const pastEnd = paginateRows(rows, { page: 9, limit: 2 });
    assert.deepEqual(pastEnd.rows, []);
    assert.equal(pastEnd.totalCount, 3);
  });

  test("csv export carries attendance and neutralizes formula like names", () => {
    const rows = buildRoster([
      {
        ...soloRegistration,
        participant: {
          _id: "user-solo",
          name: "=2+2",
          email: "solo@example.test",
        },
      },
      teamRegistration,
    ]);
    const csv = rosterToCsv(rows);
    assert.match(csv, /"Name","Email","Registration Type"/);
    assert.match(csv, /"'=2\+2"/);
    assert.match(csv, /"Second","second@example\.test","team","Team One","registered","yes","2027-01-02T09:00:00\.000Z","user-volunteer"/);
    assert.ok(csv.endsWith("\r\n"));
  });
});

const {
  buildRosterPipeline,
  buildRosterExportPipeline,
  formatRosterPage,
} = require("../utils/checkIn");

test("roster pipeline paginates and summarises inside MongoDB", () => {
  const pipeline = buildRosterPipeline("event-1", { status: "not-checked-in", page: 3, limit: 20 });
  const facet = pipeline.find((stage) => stage.$facet).$facet;
  assert.deepEqual(facet.rows.slice(-2), [{ $skip: 40 }, { $limit: 20 }]);
  assert.deepEqual(facet.rows[0], { $match: { checkedIn: false } });
  assert.ok(facet.summary && facet.filteredCount);
  assert.match(JSON.stringify(pipeline), /"from":"users"/);
  const exportPipeline = buildRosterExportPipeline("event-1", { status: "checked-in" });
  assert.equal(exportPipeline.some((stage) => stage.$skip || stage.$limit), false);
});

test("formatRosterPage derives summary and pagination metadata", () => {
  const page = formatRosterPage({
    rows: [{ attendeeKey: "a" }],
    filteredCount: [{ count: 41 }],
    summary: [{ totalAttendees: 50, checkedIn: 9 }],
  }, { page: 3, limit: 20 });
  assert.equal(page.totalPages, 3);
  assert.equal(page.hasMore, false);
  assert.deepEqual(page.summary, { totalAttendees: 50, checkedIn: 9, notCheckedIn: 41 });
});
