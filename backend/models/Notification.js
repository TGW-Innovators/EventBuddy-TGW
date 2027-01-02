const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
  {
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    type: {
      type: String,
      required: true,
      enum: [
        "registration_status",
        "waitlist_promotion",
        "waitlist_expired",
        "submission_status",
        "round_updated",
      ],
      index: true,
    },
    text: {
      type: String,
      required: true,
      maxlength: 300,
    },
    resource: {
      kind: {
        type: String,
        enum: ["event", "registration", "submission", "round"],
        required: true,
      },
      id: {
        type: mongoose.Schema.Types.ObjectId,
        required: true,
      },
      eventId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Event",
        default: undefined,
      },
    },
    readAt: {
      type: Date,
      default: null,
      index: true,
    },
    dedupeKey: {
      type: String,
      default: undefined,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

notificationSchema.index({ recipient: 1, createdAt: -1, _id: -1 });
notificationSchema.index({ recipient: 1, readAt: 1, createdAt: -1 });
notificationSchema.index(
  { recipient: 1, dedupeKey: 1 },
  { unique: true, sparse: true }
);
notificationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 15552000 }
);

module.exports = mongoose.model("Notification", notificationSchema);
