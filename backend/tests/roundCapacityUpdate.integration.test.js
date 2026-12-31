const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const { reserveRoundSeats } = require("../utils/roundCapacity");
const router = require("../routes/rounds");

const update = router.stack.find(
  ({ route }) => route?.path === "/:roundId" && route.methods.put
).route.stack.at(-1).handle;

const mongoUri = process.env.TEST_MONGO_URI;

describe("Round capacity edits", { skip: !mongoUri }, () => {
  const owner = new mongoose.Types.ObjectId();
  let round;

  before(async () => {
    await mongoose.connect(mongoUri, { dbName: "capacity_" + randomUUID() });
  });

  after(async () => {
    try {
      await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    const event = await Event.create({
      organizer: owner, title: "Demo", description: "Capacity checks",
      eventStart: new Date("2099-01-01"), eventEnd: new Date("2099-01-02"),
    });
    round = await Round.create({
      event: event._id, name: "Heat", maxParticipants: 10, acceptedParticipantCount: 7,
    });
  });

  async function edit(body) {
    const req = {
      params: { roundId: String(round._id) },
      user: { role: "organizer", _id: owner }, body,
    };
    const res = {
      status(code) { this.code = code; return this; },
      json(payload) { this.body = payload; },
    };
    await update(req, res, (err) => { res.code = err.statusCode; res.error = err; });
    return res;
  }

  test("rejects a reduction below occupancy without saving other changes", async () => {
    const result = await edit({ maxParticipants: 5, name: "Changed" });
    assert.equal(result.code, 409);
    assert.deepEqual(result.error.errors, { occupiedSeats: 7, minimumAllowedCapacity: 7 });
    const saved = await Round.findById(round._id);
    assert.equal(saved.name, "Heat");
    assert.equal(saved.maxParticipants, 10);
  });

  for (const limit of [8, 7, 0, null]) {
    test("accepts capacity " + limit, async () => {
      assert.equal((await edit({ maxParticipants: limit })).code, 200);
      const saved = await Round.findById(round._id);
      assert.equal(saved.maxParticipants, limit);
      assert.equal(saved.acceptedParticipantCount, 7);
    });
  }

  test("counts legacy teams and solo submissions before imposing a limit", async () => {
    await Round.updateOne({ _id: round._id }, { maxParticipants: null, acceptedParticipantCount: null });
    await Submission.collection.insertMany([
      { round: round._id, teamMembers: [{}, {}], participant: new mongoose.Types.ObjectId() },
      { round: round._id, teamMembers: [], participant: new mongoose.Types.ObjectId() },
    ]);
    const result = await edit({ maxParticipants: 2 });
    assert.equal(result.code, 409);
    assert.equal(result.error.errors.occupiedSeats, 3);
  });

  test("a reservation just before the write blocks a stale capacity reduction", async (t) => {
    const save = Round.prototype.save;
    t.mock.method(Round.prototype, "save", async function (...args) {
      await reserveRoundSeats(round._id, 2, round);
      return save.apply(this, args);
    });
    const result = await edit({ maxParticipants: 8 });
    assert.equal(result.code, 409);
    assert.equal(result.error.errors.occupiedSeats, 9);
    assert.equal((await Round.findById(round._id)).maxParticipants, 10);
  });

  test("a stale unlimited snapshot cannot bypass a newly imposed limit", async () => {
    await edit({ maxParticipants: null });
    const stale = await Round.findById(round._id);
    assert.equal((await edit({ maxParticipants: 7 })).code, 200);
    assert.equal(await reserveRoundSeats(round._id, 1, stale), null);
  });
});
