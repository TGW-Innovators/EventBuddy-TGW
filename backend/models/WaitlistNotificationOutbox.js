const mongoose = require("mongoose");

const notificationOutboxSchema = new mongoose.Schema({
  registration: { type: mongoose.Schema.Types.ObjectId, ref: "Registration", required: true },
  event: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
  participant: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, enum: ["promotion", "expired"], required: true },
  status: { type: String, enum: ["pending", "processing", "sent"], default: "pending", index: true },
  attempts: { type: Number, default: 0 },
  lockedAt: { type: Date, default: null },
  nextAttemptAt: { type: Date, default: Date.now, index: true },
  lastError: { type: String, default: "" },
  sentAt: { type: Date, default: null },
}, { timestamps: true });

notificationOutboxSchema.index({ registration: 1, type: 1 }, { unique: true });
notificationOutboxSchema.index({ status: 1, nextAttemptAt: 1 });

module.exports = mongoose.model("WaitlistNotificationOutbox", notificationOutboxSchema);
