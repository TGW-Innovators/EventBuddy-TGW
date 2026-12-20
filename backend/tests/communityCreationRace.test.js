const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Community = require("../models/Community");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const communityRouter = require("../routes/community");

const getCommunity = communityRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.get
).route.stack.at(-1).handle;

const eventId = new mongoose.Types.ObjectId();
const organizerId = new mongoose.Types.ObjectId();
const participantId = new mongoose.Types.ObjectId();
const event = {
  _id: eventId,
  title: "Race Hack",
  organizer: organizerId,
  status: "published",
  visibility: "public",
  bannerUrl: "",
  judges: [],
};
const organizer = { _id: organizerId, role: "organizer", email: "org@example.test" };
const participant = { _id: participantId, role: "participant", email: "p@example.test" };

const duplicateKeyError = () =>
  Object.assign(new Error("E11000 duplicate key error collection: communities index: event_1"), { code: 11000 });

/**
 * In-memory stand-in for the communities collection with a unique event index.
 * findOne waits until `readers` requests have read, so they all miss the community
 * before any of them creates it: the race from the issue, made deterministic.
 */
function mockCommunityStore(t, { readers = 2 } = {}) {
  let stored = null;
  let reads = 0;
  let releaseReaders;
  const allRead = new Promise((resolve) => {
    releaseReaders = resolve;
  });

  const toDocument = () => {
    const doc = {
      _id: stored._id,
      event: stored.event,
      members: stored.members.map((member) => ({ ...member })),
      async save() {
        // Mongoose saves array pushes as an atomic $push, so append only new members.
        for (const member of doc.members) {
          if (!stored.members.some((m) => String(m.user) === String(member.user))) {
            stored.members.push({ ...member });
          }
        }
        return doc;
      },
      async populate() {
        return doc;
      },
    };
    return doc;
  };

  const findOne = t.mock.method(Community, "findOne", async (filter) => {
    assert.equal(String(filter.event), String(eventId));
    if (reads < readers) {
      reads += 1;
      if (reads === readers) releaseReaders();
      await allRead;
    }
    return stored ? toDocument() : null;
  });

  const create = t.mock.method(Community, "create", async (data) => {
    await new Promise((resolve) => setImmediate(resolve));
    if (stored) throw duplicateKeyError();
    stored = { _id: new mongoose.Types.ObjectId(), event: data.event, members: [...data.members] };
    return toDocument();
  });

  return { findOne, create, get stored() { return stored; } };
}

function mockEventAccess(t) {
  t.mock.method(Event, "findById", () => ({ select: async () => event }));
  t.mock.method(Registration, "findOne", async (filter) =>
    filter.$or.some((condition) => String(condition.participant) === String(participantId))
      ? { _id: "registration", participant: participantId, status: "registered" }
      : null);
}

async function requestCommunity(user) {
  const result = {};
  const res = {
    status(code) {
      result.status = code;
      return this;
    },
    json(data) {
      result.data = data;
    },
  };
  await getCommunity({ params: { eventId: String(eventId) }, user }, res, (error) => {
    result.error = error;
  });
  return result;
}

describe("Race-safe community creation (#184)", () => {
  test("concurrent first-time requests both succeed and share the single created community", async (t) => {
    mockEventAccess(t);
    const store = mockCommunityStore(t);

    const [first, second] = await Promise.all([requestCommunity(organizer), requestCommunity(participant)]);

    for (const result of [first, second]) {
      assert.equal(result.error, undefined);
      assert.equal(result.status, 200);
      assert.equal(result.data.success, true);
    }
    assert.equal(String(first.data.community._id), String(second.data.community._id));
    assert.equal(String(first.data.community._id), String(store.stored._id));

    // Both requests tried to create; exactly one insert won and the other recovered.
    assert.equal(store.create.mock.callCount(), 2);
    const outcomes = await Promise.allSettled(store.create.mock.calls.map((call) => call.result));
    assert.deepEqual(outcomes.map((o) => o.status).sort(), ["fulfilled", "rejected"]);

    // The loser re-read the winning document and still joined it.
    const memberIds = store.stored.members.map((m) => String(m.user));
    assert.deepEqual(memberIds.sort(), [String(organizerId), String(participantId)].sort());
  });

  test("an existing community is returned without attempting creation", async (t) => {
    mockEventAccess(t);
    const store = mockCommunityStore(t, { readers: 1 });

    await requestCommunity(organizer);
    const again = await requestCommunity(participant);

    assert.equal(again.status, 200);
    assert.equal(store.create.mock.callCount(), 1);
  });

  test("errors other than a duplicate key are not swallowed", async (t) => {
    mockEventAccess(t);
    t.mock.method(Community, "findOne", async () => null);
    const failure = Object.assign(new Error("connection reset"), { code: 6 });
    t.mock.method(Community, "create", async () => {
      throw failure;
    });

    const result = await requestCommunity(organizer);

    assert.equal(result.status, undefined);
    assert.equal(result.error, failure);
  });

  test("a duplicate-key error is rethrown if the winning community cannot be read", async (t) => {
    mockEventAccess(t);
    const findOne = t.mock.method(Community, "findOne", async () => null);
    const duplicate = duplicateKeyError();
    t.mock.method(Community, "create", async () => {
      throw duplicate;
    });

    const result = await requestCommunity(organizer);

    assert.equal(result.error, duplicate);
    assert.equal(findOne.mock.callCount(), 2);
  });

  test("the unique event index remains the final integrity safeguard", () => {
    assert.equal(Community.schema.path("event").options.unique, true);
  });

  test("adding a member is saved as an atomic $push, so concurrent joins do not overwrite each other", () => {
    const community = Community.hydrate({
      _id: new mongoose.Types.ObjectId(),
      event: eventId,
      name: "Race Hack Community",
      members: [{ user: organizerId, role: "admin" }],
      __v: 0,
    });

    community.members.push({ user: participantId, role: "member" });

    const changes = community.getChanges();
    assert.ok(changes.$push?.members, "expected a $push update for members");
    assert.equal(changes.$set?.members, undefined);
  });
});
