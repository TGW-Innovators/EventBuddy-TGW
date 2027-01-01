const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  getRegistrationSeatCount,
  hasUnlimitedCapacity,
  canFitSeats,
  selectNextEligible,
  planWaitlistPromotion,
  getSeatCountAfterCancellation,
} = require("../utils/waitlistService");

function waitlistedRegistration(id, registrationType, teamSize = 1) {
  return {
    _id: id,
    status: "waitlisted",
    registrationType,
    teamMembers:
      registrationType === "team"
        ? Array.from({ length: teamSize }, (_, index) => ({
            name: "Member " + index,
            email: "member" + index + "@example.com",
            status: "accepted",
          }))
        : [],
  };
}

describe("Waitlist seat accounting", () => {
  test("solo registrations consume exactly one participant seat", () => {
    assert.equal(getRegistrationSeatCount(waitlistedRegistration("solo", "solo")), 1);
  });

  test("team registrations consume one seat per member including their leader", () => {
    assert.equal(
      getRegistrationSeatCount(waitlistedRegistration("team", "team", 4)),
      4
    );
  });

  test("cancelling a team releases all of its seats without a negative count", () => {
    const team = waitlistedRegistration("team", "team", 3);

    assert.equal(getSeatCountAfterCancellation(8, team), 5);
    assert.equal(getSeatCountAfterCancellation(2, team), 0);
  });
});

describe("Waitlist capacity boundaries", () => {
  test("allows a promotion that exactly fills the event", () => {
    assert.equal(canFitSeats(10, 7, 3), true);
  });

  test("rejects a promotion that would exceed event capacity", () => {
    assert.equal(canFitSeats(10, 8, 3), false);
  });

  test("treats an unset or zero participant limit as unlimited", () => {
    assert.equal(canFitSeats(null, 100, 25), true);
    assert.equal(canFitSeats(0, 100, 25), true);
  });
});

describe("FIFO waitlist promotion planning", () => {
  test("promotes eligible entries in FIFO order and skips teams that do not fit", () => {
    const waitlist = [
      waitlistedRegistration("large-team", "team", 4),
      waitlistedRegistration("first-solo", "solo"),
      waitlistedRegistration("small-team", "team", 2),
      waitlistedRegistration("last-solo", "solo"),
    ];

    // Three seats remain. The first team needs four, so the next eligible
    // solo entry is promoted, followed by the two-seat team.
    const plan = planWaitlistPromotion(waitlist, 7, 10);

    assert.deepEqual(
      plan.promoted.map((entry) => entry._id),
      ["first-solo", "small-team"]
    );
    assert.equal(plan.occupiedSeats, 10);
  });

  test("does not promote a later entry when an earlier eligible entry fills capacity", () => {
    const waitlist = [
      waitlistedRegistration("first-team", "team", 3),
      waitlistedRegistration("next-solo", "solo"),
    ];

    const plan = planWaitlistPromotion(waitlist, 2, 5);

    assert.deepEqual(
      plan.promoted.map((entry) => entry._id),
      ["first-team"]
    );
    assert.equal(plan.occupiedSeats, 5);
  });

  test("promotes every entry when capacity is unlimited", () => {
    const waitlist = [
      waitlistedRegistration("team", "team", 5),
      waitlistedRegistration("solo", "solo"),
    ];

    const plan = planWaitlistPromotion(waitlist, 40, null);

    assert.deepEqual(
      plan.promoted.map((entry) => entry._id),
      ["team", "solo"]
    );
    assert.equal(plan.occupiedSeats, 46);
  });

  test("leaves the queue untouched when no entry can fit", () => {
    const waitlist = [
      waitlistedRegistration("team-a", "team", 4),
      waitlistedRegistration("team-b", "team", 3),
    ];

    const plan = planWaitlistPromotion(waitlist, 8, 10);

    assert.deepEqual(plan.promoted, []);
    assert.equal(plan.occupiedSeats, 8);
    assert.equal(
      selectNextEligible(waitlist, 8, 10),
      null
    );
  });

  test("selects the first eligible entry in the supplied FIFO queue", () => {
    const waitlist = [
      waitlistedRegistration("too-large", "team", 5),
      waitlistedRegistration("first-fit", "team", 2),
      waitlistedRegistration("later-fit", "solo"),
    ];

    assert.equal(
      selectNextEligible(waitlist, 3, 5)._id,
      "first-fit"
    );
  });
});


async function withModelStubs(eventState, waitlist, callback) {
  const Event = require("../models/Event");
  const Registration = require("../models/Registration");
  const WaitlistNotificationOutbox = require("../models/WaitlistNotificationOutbox");
  const original = {
    outboxUpdateOne: WaitlistNotificationOutbox.updateOne,
    findById: Event.findById,
    updateOne: Event.updateOne,
    eventFindOneAndUpdate: Event.findOneAndUpdate,
    find: Registration.find,
    registrationFindOneAndUpdate: Registration.findOneAndUpdate,
  };

  const event = {
    _id: "event-1",
    maxParticipants: eventState.maxParticipants,
    registeredParticipantCount: eventState.registeredParticipantCount,
    registrationRevision: 0,
    async save() {
      return this;
    },
  };

  Event.findById = () => ({
    session: async () => event,
  });

  Event.updateOne = async (_filter, update) => {
    event.registrationRevision += update.$inc?.registrationRevision || 0;
    return { matchedCount: 1, modifiedCount: 1 };
  };

  Event.findOneAndUpdate = async (filter, update) => {
    if (filter.registeredParticipantCount !== undefined) {
      if (filter.registeredParticipantCount !== event.registeredParticipantCount) {
        return null;
      }
      event.registeredParticipantCount = update.$set.registeredParticipantCount;
      event.registrationRevision += update.$inc?.registrationRevision || 0;
      return { ...event };
    }

    const seats = update.$inc.registeredParticipantCount;
    const unlimited =
      event.maxParticipants === null ||
      event.maxParticipants === undefined ||
      event.maxParticipants === 0;

    if (!unlimited && event.registeredParticipantCount + seats > event.maxParticipants) {
      return null;
    }

    event.registeredParticipantCount += seats;
    return { ...event };
  };

  Registration.find = () => {
    const query = {
      select() {
        return this;
      },
      sort() {
        const dateValue = (value) => value ? new Date(value).getTime() : 0;
        waitlist.sort((left, right) => {
          const primary = dateValue(left.waitlistedAt) - dateValue(right.waitlistedAt);
          if (primary !== 0) return primary;
          const secondary = dateValue(left.registeredAt) - dateValue(right.registeredAt);
          if (secondary !== 0) return secondary;
          return String(left._id).localeCompare(String(right._id));
        });
        return this;
      },
      session() {
        return this;
      },
      lean() {
        return this;
      },
      then(resolve, reject) {
        return Promise.resolve(waitlist).then(resolve, reject);
      },
    };
    return query;
  };

  WaitlistNotificationOutbox.updateOne = async () => ({ acknowledged: true, upsertedCount: 1 });

  Registration.findOneAndUpdate = async (filter, update) => {
    const registration = waitlist.find(
      (entry) =>
        String(entry._id) === String(filter._id) &&
        entry.status === filter.status
    );
    if (!registration) return null;
    Object.assign(registration, update.$set);
    return registration;
  };

  try {
    return await callback(event, waitlist);
  } finally {
    Event.findById = original.findById;
    Event.updateOne = original.updateOne;
    Event.findOneAndUpdate = original.eventFindOneAndUpdate;
    Registration.find = original.find;
    Registration.findOneAndUpdate = original.registrationFindOneAndUpdate;
    WaitlistNotificationOutbox.updateOne = original.outboxUpdateOne;
  }
}

test("initializes legacy event seat counters from confirmed solo and team registrations", async () => {
  const { ensureRegisteredSeatCount } = require("../utils/waitlistService");
  const confirmed = [
    { ...waitlistedRegistration("solo-registered", "solo"), status: "registered" },
    { ...waitlistedRegistration("team-registered", "team", 3), status: "registered" },
  ];

  await withModelStubs(
    { maxParticipants: 20, registeredParticipantCount: null },
    confirmed,
    async (event) => {
      const initialized = await ensureRegisteredSeatCount("event-1", {});
      assert.equal(initialized.registeredParticipantCount, 4);
      assert.equal(event.registeredParticipantCount, 4);
    }
  );
});

test("promotion service skips an oversized team and promotes the next FIFO entries that fit", async () => {
  const { promoteWaitlistedInSession } = require("../utils/waitlistService");
  const queue = [
    {
      ...waitlistedRegistration("small-team", "team", 2),
      waitlistedAt: new Date("2026-01-03T10:00:00Z"),
    },
    {
      ...waitlistedRegistration("solo", "solo"),
      waitlistedAt: new Date("2026-01-02T10:00:00Z"),
    },
    {
      ...waitlistedRegistration("large-team", "team", 4),
      waitlistedAt: new Date("2026-01-01T10:00:00Z"),
    },
  ];

  await withModelStubs(
    { maxParticipants: 10, registeredParticipantCount: 7 },
    queue,
    async (event, waiting) => {
      const promoted = await promoteWaitlistedInSession("event-1", {});
      assert.deepEqual(promoted.map((entry) => entry._id), ["solo", "small-team"]);
      assert.equal(event.registeredParticipantCount, 10);
      for (const offer of promoted) {
        assert.equal(offer.status, "offered");
        assert.ok(offer.promotionExpiresAt > new Date());
        assert.equal(typeof offer.promotionToken, "string");
      }
      assert.notEqual(promoted[0].promotionToken, promoted[1].promotionToken);
      assert.equal(
        waiting.find((entry) => entry._id === "large-team").status,
        "waitlisted"
      );
    }
  );
});

test("cancelling a team releases all seats and promotes FIFO waitlist entries", async () => {
  const {
    releaseSeatsInSession,
    promoteWaitlistedInSession,
    getRegistrationSeatCount,
  } = require("../utils/waitlistService");

  const cancelledTeam = waitlistedRegistration("cancelled-team", "team", 3);
  const queue = [
    {
      ...waitlistedRegistration("team-four", "team", 4),
      waitlistedAt: new Date("2026-01-01T10:00:00Z"),
    },
    {
      ...waitlistedRegistration("solo-next", "solo"),
      waitlistedAt: new Date("2026-01-02T10:00:00Z"),
    },
  ];

  await withModelStubs(
    { maxParticipants: 8, registeredParticipantCount: 6 },
    queue,
    async (event) => {
      await releaseSeatsInSession(
        "event-1",
        getRegistrationSeatCount(cancelledTeam),
        {}
      );
      assert.equal(event.registeredParticipantCount, 3);

      const promoted = await promoteWaitlistedInSession("event-1", {});
      assert.deepEqual(promoted.map((entry) => entry._id), ["team-four", "solo-next"]);
      assert.equal(event.registeredParticipantCount, 8);
      assert.ok(event.registeredParticipantCount <= event.maxParticipants);
    }
  );
});

describe("Negative capacity values", () => {
  test("only null, undefined and zero mean unlimited capacity", () => {
    assert.equal(hasUnlimitedCapacity(null), true);
    assert.equal(hasUnlimitedCapacity(undefined), true);
    assert.equal(hasUnlimitedCapacity(0), true);
    assert.equal(hasUnlimitedCapacity(10), false);
    assert.equal(hasUnlimitedCapacity(-1), false);
    assert.equal(hasUnlimitedCapacity(-100), false);
  });

  test("negative capacity fits no seats and promotes nobody", () => {
    assert.equal(canFitSeats(-5, 0, 1), false);
    const plan = planWaitlistPromotion(
      [waitlistedRegistration("solo", "solo")],
      0,
      -5
    );
    assert.deepEqual(plan.promoted, []);
    assert.equal(plan.occupiedSeats, 0);
  });

  test("null, zero and positive capacities keep their existing meaning", () => {
    assert.equal(canFitSeats(null, 100, 25), true);
    assert.equal(canFitSeats(0, 100, 25), true);
    assert.equal(canFitSeats(10, 7, 3), true);
    assert.equal(canFitSeats(10, 8, 3), false);
  });
});
