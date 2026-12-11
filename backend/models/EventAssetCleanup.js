const mongoose = require("mongoose");

const eventAssetCleanupSchema = new mongoose.Schema(
  {
    eventId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    urls: { type: [String], default: [] },
    status: {
      type: String,
      enum: ["pending", "processing", "completed"],
      default: "pending",
      index: true,
    },
    attempts: { type: Number, default: 0 },
    nextRetryAt: { type: Date, default: Date.now, index: true },
    leaseUntil: { type: Date, default: null },
    lastError: { type: String, default: "" },
  },
  { timestamps: true }
);

eventAssetCleanupSchema.index({ status:  1, nextRetryAt: 1, leaseUntil: 1 });

module.exports = mongoose.model("EventAssetCleanup", eventAssetCleanupSchema);
