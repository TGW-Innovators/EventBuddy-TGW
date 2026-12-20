const mongoose = require("mongoose");
const Reservation = require("../models/ScheduleReservation");
const Lock = require("../models/ScheduleLock");
const { keys, suggestAlternatives } = require("./schedulingEngine");
async function reserve(event, candidate) {
  const resourceKeys = keys(candidate);
  // Initialize lock documents outside the transaction; concurrent creation is harmless.
  for (const key of resourceKeys) {
    try { await Lock.updateOne({ _id: key }, { $setOnInsert: { revision: 0 } }, { upsert: true }); }
    catch (err) { if (err.code !== 11000) throw err; }
  }
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      // Acquire all shared write-conflict points before reading reservations.
      for (const key of resourceKeys) {
        const result = await Lock.updateOne({ _id: key }, { $inc: { revision: 1 } }, { session });
        if (result.matchedCount !== 1) throw new Error("Scheduling lock missing");
      }
      const overlap = await Reservation.exists({
        keys: { $in: resourceKeys }, start: { $lt: candidate.end }, end: { $gt: candidate.start },
      }).session(session);
      if (overlap) return null;
      const [created] = await Reservation.create([{
        event: event._id, start: candidate.start, end: candidate.end, venue: candidate.venue,
        speakers: candidate.speakers, resources: candidate.resources, keys: resourceKeys,
      }], { session });
      return created;
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  } finally { await session.endSession(); }
}
async function alternatives(event, candidate) {
  const allKeys = [...new Set([ ...keys(candidate), ...candidate.alternativeVenues.map(v => "venue:" + v) ])];
  const horizon = new Date(Math.min(+event.eventEnd, +candidate.end + 86400000));
  const bookings = await Reservation.find({
    keys: { $in: allKeys }, start: { $lt: horizon }, end: { $gt: candidate.start },
  }).select("keys start end").limit(10001).lean();
  // Never suggest from an incomplete availability snapshot.
  if (bookings.length > 10000) return [];
  return suggestAlternatives(candidate, bookings, event.eventEnd);
}
module.exports = { reserve, alternatives };
