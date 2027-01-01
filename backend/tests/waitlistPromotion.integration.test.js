const assert = require("node:assert/strict");
const { after, before, beforeEach, describe, test } = require("node:test");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const WaitlistNotificationOutbox = require("../models/WaitlistNotificationOutbox");
const { confirmPromotion, expirePromotion, promoteWaitlistedRegistrations } = require("../utils/waitlistService");

const mongoUri = process.env.TEST_MONGO_URI;

describe("waitlist promotion lifecycle against MongoDB replica set", {
  skip: !mongoUri && "Set TEST_MONGO_URI to a replica-set MongoDB deployment",
}, () => {
  let organizer;
  let event;

  before(async () => {
    await mongoose.connect(mongoUri, { dbName: "waitlist_lifecycle_" + new mongoose.Types.ObjectId().toString() });
    await Promise.all([Event.init(), Registration.init(), WaitlistNotificationOutbox.init()]);
    organizer = new mongoose.Types.ObjectId();
  });

  beforeEach(async () => {
    await Promise.all([Event, Registration, WaitlistNotificationOutbox].map((model) => model.deleteMany({})));
    event = await Event.create({
      organizer,
      title: "Waitlist lifecycle",
      description: "Transaction-backed lifecycle test",
      eventStart: new Date(Date.now() + 7 * 86400000),
      eventEnd: new Date(Date.now() + 8 * 86400000),
      status: "published",
      allowSolo: true,
      allowTeam: true,
      maxParticipants: 1,
      registeredParticipantCount: 0,
    });
  });

  after(async () => {
    await mongoose.disconnect();
  });

  async function createRegistration({ status = "offered", participant = new mongoose.Types.ObjectId(), token = "valid-token", expiresAt = new Date(Date.now() + 3600000), waitlistedAt = null } = {}) {
    return Registration.create({
      event: event._id,
      participant,
      registrationType: "solo",
      status,
      promotionToken: token,
      promotionExpiresAt: expiresAt,
      waitlistedAt,
    });
  }

  test("confirms a valid offer exactly once and rejects invalid or consumed tokens", async () => {
    const participant = new mongoose.Types.ObjectId();
    const offer = await createRegistration({ participant });
    const confirmed = await confirmPromotion(event._id, participant, "valid-token");
    assert.equal(String(confirmed._id), String(offer._id));
    assert.equal(confirmed.status, "registered");
    const confirmedRecord = await Registration.findById(offer._id).select("+promotionToken");
    assert.equal(confirmedRecord.promotionToken, null);
    assert.equal(await confirmPromotion(event._id, participant, "valid-token"), null);
    assert.equal(await confirmPromotion(event._id, participant, "wrong-token"), null);
  });

  test("rejects expired tokens", async () => {
    const participant = new mongoose.Types.ObjectId();
    await createRegistration({ participant, expiresAt: new Date(Date.now() - 1000) });
    assert.equal(await confirmPromotion(event._id, participant, "valid-token"), null);
  });

  test("expiry reclamation is idempotent and promotes the next FIFO participant", async () => {
    const expired = await createRegistration({ expiresAt: new Date(Date.now() - 1000) });
    await Event.updateOne({ _id: event._id }, { $set: { registeredParticipantCount: 1 } });
    const next = await createRegistration({
      status: "waitlisted",
      token: null,
      expiresAt: null,
      waitlistedAt: new Date(Date.now() - 500),
    });

    const outcome = await expirePromotion(event._id, expired._id, new Date());
    assert.ok(outcome);
    assert.equal(outcome.expired.status, "cancelled");
    assert.equal(outcome.promoted.length, 1);
    assert.equal(String(outcome.promoted[0]._id), String(next._id));
    assert.equal(outcome.promoted[0].status, "offered");
    assert.equal(await expirePromotion(event._id, expired._id, new Date()), null);

    const updatedEvent = await Event.findById(event._id);
    assert.equal(updatedEvent.registeredParticipantCount, 1);
    assert.equal(await WaitlistNotificationOutbox.countDocuments({ registration: next._id, type: "promotion" }), 1);
    assert.equal(await WaitlistNotificationOutbox.countDocuments({ registration: expired._id, type: "expired" }), 1);
  });

  test("concurrent promotion attempts never reserve more than event capacity", async () => {
    await createRegistration({ status: "waitlisted", token: null, expiresAt: null, waitlistedAt: new Date(Date.now() - 2000) });
    await createRegistration({ status: "waitlisted", token: null, expiresAt: null, waitlistedAt: new Date(Date.now() - 1000) });

    await Promise.all([
      promoteWaitlistedRegistrations(event._id),
      promoteWaitlistedRegistrations(event._id),
    ]);

    const updatedEvent = await Event.findById(event._id);
    assert.equal(updatedEvent.registeredParticipantCount, 1);
    assert.equal(await Registration.countDocuments({ event: event._id, status: "offered" }), 1);
  });

  test("concurrent confirmation and expiry cannot both consume an offer", async () => {
    const participant = new mongoose.Types.ObjectId();
    const expired = await createRegistration({ participant, expiresAt: new Date(Date.now() - 1000) });
    await Event.updateOne({ _id: event._id }, { $set: { registeredParticipantCount: 1 } });

    const [confirmed, reclaimed] = await Promise.all([
      confirmPromotion(event._id, participant, "valid-token"),
      expirePromotion(event._id, expired._id, new Date()),
    ]);
    assert.equal(confirmed, null);
    assert.ok(reclaimed);
    const final = await Registration.findById(expired._id);
    assert.equal(final.status, "cancelled");
    assert.equal((await Event.findById(event._id)).registeredParticipantCount, 0);
  });
});
