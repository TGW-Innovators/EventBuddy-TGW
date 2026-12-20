const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  event: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
  start: { type: Date, required: true },
  end: { type: Date, required: true },
  venue: { type: String, required: true },
  speakers: [String],
  resources: [String],
  keys: [String],
}, { timestamps: true });
schema.index({ keys: 1, start: 1, end: 1 });
schema.index({ event: 1, start: 1 });
module.exports = mongoose.model("ScheduleReservation", schema);
