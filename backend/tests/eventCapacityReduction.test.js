const { after, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const EventAudit = require("../models/EventAudit");
const Registration = require("../models/Registration");
const waitlistService = require("../utils/waitlistService");
const { mock } = require("node:test");

mock.method(waitlistService, "promoteWaitlistedRegistrations", async () => []);
mock.method(EventAudit, "create", async (data) => data);
after(() => mock.restoreAll());

const eventsRouter = require("../routes/events");

const putEventHandler = eventsRouter.stack.find(
  ({ route }) => route?.path === "/:id" && route.methods.put
).route.stack.at(-1).handle;

const basePayload = {
  title: "Updated Summit",
  description: "An updated event description with sufficient length.",
  category: "hackathon",
  eventType: "virtual",
  virtualLink: "https://meet.example.com/room",
  eventStart: "2026-12-10T10:00:00Z",
  eventEnd: "2026-12-10T18:00:00Z",
};

async function invokeUpdate(eventId, body) {
  const response = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
  let error = null;
  await putEventHandler(
    {
      params: { id: eventId },
      user: { _id: "organizer-1", role: "organizer" },
      body,
    },
    response,
    (err) => {
      error = err || null;
    }
  );
  return { response, error };
}

function createEventStore(initialEvent, confirmedRegistrations = []) {
  const state = { ...initialEvent };

  function attachPopulate(docPromise) {
    return {
      populate() {
        return docPromise;
      },
      then(resolve, reject) {
        return docPromise.then(resolve, reject);
      },
    };
  }

  async function findById(id) {
    if (String(id) !== String(state._id)) return null;
    return { ...state };
  }

  function findOneAndUpdate(filter, update) {
    const work = (async () => {
      if (String(filter._id) !== String(state._id)) return null;

      if (Object.hasOwn(filter, "registeredParticipantCount")) {
        const cond = filter.registeredParticipantCount;
        if (cond === null && state.registeredParticipantCount !== null) {
          return null;
        }
        if (cond && typeof cond === "object" && Number.isFinite(cond.$lte)) {
          if (state.registeredParticipantCount == null || state.registeredParticipantCount > cond.$lte) {
            return null;
          }
        }
      }

      if (update.$set) {
        for (const [key, val] of Object.entries(update.$set)) {
          if (val !== undefined) {
            state[key] = val;
          }
        }
      }
      if (update.$inc?.registrationRevision) {
        state.registrationRevision = (state.registrationRevision || 0) + update.$inc.registrationRevision;
      }
      return { ...state };
    })();

    return attachPopulate(work);
  }

  function registrationFind() {
    return {
      select() {
        return this;
      },
      lean: async () => confirmedRegistrations.filter((r) => r.status === "registered"),
    };
  }

  return { state, findById, findOneAndUpdate, registrationFind };
}

describe("Event capacity reduction invariant (#277)", () => {
  test("rejects capacity reduction below occupied solo registrations with minimumAllowedCapacity in 409", async (t) => {
    const store = createEventStore({
      _id: "event-solo",
      organizer: "organizer-1",
      status: "published",
      maxParticipants: 10,
      registeredParticipantCount: 4,
      registrationRevision: 0,
    });

    t.mock.method(Event, "findById", store.findById);
    t.mock.method(Event, "findOneAndUpdate", store.findOneAndUpdate);

    const denied = await invokeUpdate("event-solo", { ...basePayload, maxParticipants: 3 });
    assert.equal(denied.error?.statusCode, 409);
    assert.match(denied.error.message, /Minimum allowed capacity is 4/);
    assert.equal(denied.error.errors?.[0]?.field, "maxParticipants");
    assert.equal(denied.error.errors?.[0]?.minimumAllowedCapacity, 4);
    assert.equal(store.state.maxParticipants, 10);

    // Reducing to exact occupied count (4) succeeds
    const exact = await invokeUpdate("event-solo", { ...basePayload, maxParticipants: 4 });
    assert.equal(exact.error, null);
    assert.equal(exact.response.statusCode, 200);
    assert.equal(exact.response.body.event.maxParticipants, 4);
  });

  test("calculates legacy occupied seats using team seat semantics (1 per member including leader)", async (t) => {
    const registrations = [
      { status: "registered", registrationType: "solo", teamMembers: [] }, // 1 seat
      {
        status: "registered",
        registrationType: "team",
        teamMembers: [
          { name: "Lead", email: "l@test.com" },
          { name: "M2", email: "m2@test.com" },
          { name: "M3", email: "m3@test.com" },
        ],
      }, // 3 seats
      { status: "cancelled", registrationType: "solo", teamMembers: [] }, // ignored
      { status: "waitlisted", registrationType: "team", teamMembers: [{}, {}] }, // ignored
    ];

    const store = createEventStore(
      {
        _id: "event-team",
        organizer: "organizer-1",
        status: "published",
        maxParticipants: 10,
        registeredParticipantCount: null,
        registrationRevision: 0,
      },
      registrations
    );

    t.mock.method(Event, "findById", store.findById);
    t.mock.method(Event, "findOneAndUpdate", store.findOneAndUpdate);
    t.mock.method(Registration, "find", store.registrationFind);

    // 1 + 3 = 4 occupied seats -> capacity 3 must be rejected
    const denied = await invokeUpdate("event-team", { ...basePayload, maxParticipants: 3 });
    assert.equal(denied.error?.statusCode, 409);
    assert.match(denied.error.message, /4/);
    assert.equal(denied.error.errors?.[0]?.minimumAllowedCapacity, 4);
    assert.equal(store.state.registeredParticipantCount, 4);
    assert.equal(store.state.maxParticipants, 10);

    // Capacity 4 succeeds cleanly
    const allowed = await invokeUpdate("event-team", { ...basePayload, maxParticipants: 4 });
    assert.equal(allowed.error, null);
    assert.equal(allowed.response.statusCode, 200);
    assert.equal(allowed.response.body.event.maxParticipants, 4);
  });

  test("unlimited capacity (null and 0) and omitted maxParticipants always succeed regardless of registered seats", async (t) => {
    const store = createEventStore({
      _id: "event-unlim",
      organizer: "organizer-1",
      status: "published",
      maxParticipants: 5,
      registeredParticipantCount: 5,
      registrationRevision: 0,
    });

    t.mock.method(Event, "findById", store.findById);
    t.mock.method(Event, "findOneAndUpdate", store.findOneAndUpdate);

    const setNull = await invokeUpdate("event-unlim", { ...basePayload, maxParticipants: null });
    assert.equal(setNull.error, null);
    assert.equal(setNull.response.body.event.maxParticipants, null);

    const setZero = await invokeUpdate("event-unlim", { ...basePayload, maxParticipants: 0 });
    assert.equal(setZero.error, null);
    assert.equal(setZero.response.body.event.maxParticipants, 0);

    const omitted = await invokeUpdate("event-unlim", { ...basePayload });
    assert.equal(omitted.error, null);
    assert.equal(omitted.response.statusCode, 200);
  });

  test("atomic conditional update rejects reduction when concurrent registration bumps occupied seats in between", async (t) => {
    const store = createEventStore({
      _id: "event-race",
      organizer: "organizer-1",
      status: "published",
      maxParticipants: 10,
      registeredParticipantCount: 4,
      registrationRevision: 0,
    });

    t.mock.method(Event, "findById", store.findById);

    const baseFindOneAndUpdate = store.findOneAndUpdate;
    t.mock.method(Event, "findOneAndUpdate", (filter, update) => {
      // Simulate a concurrent 2-seat team reservation landing right before the atomic update filter runs
      if (filter.registeredParticipantCount?.$lte === 5) {
        store.state.registeredParticipantCount = 6;
      }
      return baseFindOneAndUpdate(filter, update);
    });

    const raceResult = await invokeUpdate("event-race", { ...basePayload, maxParticipants: 5 });
    assert.equal(raceResult.error?.statusCode, 409);
    assert.equal(raceResult.error.errors?.[0]?.minimumAllowedCapacity, 6);
    assert.match(raceResult.error.message, /Minimum allowed capacity is 6/);
    assert.equal(store.state.maxParticipants, 10);
  });
});
