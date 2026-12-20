const { test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const { bookingSchema } = require("../utils/schedulingEngine");
const { reserve } = require("../utils/schedulingService");
const Reservation = require("../models/ScheduleReservation");
const Lock = require("../models/ScheduleLock");
if (process.env.CI === "true" && !process.env.SCHEDULING_TEST_MONGODB_URI) {
  throw new Error("SCHEDULING_TEST_MONGODB_URI is required in CI");
}
test("MongoDB concurrent reservations across events commit only one overlapping booking", { skip: !process.env.SCHEDULING_TEST_MONGODB_URI }, async () => {
  await mongoose.connect(process.env.SCHEDULING_TEST_MONGODB_URI, { dbName: "scheduling_test_" + randomUUID().replace(/-/g, "") });
  try {
    await Promise.all([Reservation.init(), Lock.init()]);
    const event = () => ({ _id: new mongoose.Types.ObjectId() });
    for (const shared of ["venue", "speaker", "equipment"]) {
    await Reservation.deleteMany({});
    const booking = bookingSchema.parse({ start: "2027-01-01T10:00:00Z", end: "2027-01-01T11:00:00Z", venue: "room", speakers: shared === "speaker" ? ["speaker"] : [], resources: shared === "equipment" ? ["projector"] : [] });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => reserve(event(), { ...booking, venue: shared === "venue" ? "room" : `room-${i}` })));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await Reservation.countDocuments(), 1);
    const adjacent = { ...booking, venue: results.find(Boolean).venue, start: booking.end, end: new Date("2027-01-01T12:00:00Z") };
    assert.ok(await reserve(event(), adjacent));
    assert.equal(await Reservation.countDocuments(), 2);
    const independent = { ...booking, venue: "independent", speakers: [], resources: [] };
    assert.ok(await reserve(event(), independent));
    assert.equal(await Reservation.countDocuments(), 3);
    }
  } finally {
    try { await mongoose.connection.dropDatabase(); }
    finally { await mongoose.disconnect(); }
  }
});
