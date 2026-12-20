const mongoose = require("mongoose");

const deliveryRecipientSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, trim: true, lowercase: true },
    name: { type: String, default: "" },
    status: {
      type: String,
      enum: ["pending", "sending", "sent", "failed", "bounced"],
      default: "pending",
    },
    attemptCount: { type: Number, default: 0 },
    permanentBounce: { type: Boolean, default: false },
    lastError: { type: String, default: "" },
    sentAt: { type: Date, default: null },
  },
  { _id: false }
);

const scheduledEmailSchema = new mongoose.Schema(
  {
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
      required: [true, "Event reference is required"],
    },
    organizer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Organizer reference is required"],
    },
    subject: {
      type: String,
      required: [true, "Email subject is required"],
      trim: true,
    },
    htmlContent: {
      type: String,
      required: [true, "Email HTML content is required"],
    },
    targetAudience: {
      type: String,
      enum: ["all_registered", "shortlisted", "rejected", "custom"],
      default: "all_registered",
    },
    customRecipients: [
      {
        email: { type: String, trim: true, lowercase: true },
        name: { type: String, trim: true },
      },
    ],
    scheduledAt: {
      type: Date,
      required: [true, "Scheduled date/time is required"],
    },
    status: {
      type: String,
      enum: ["scheduled", "sending", "sent", "failed", "cancelled", "no_recipients"],
      default: "scheduled",
    },
    processingToken: {
      type: String,
      default: null,
      select: false,
    },
    processingStartedAt: {
      type: Date,
      default: null,
    },
    processingLeaseUntil: {
      type: Date,
      default: null,
    },
    dispatchAttempts: {
      type: Number,
      default: 0,
    },
    maxRetryAttempts: {
      type: Number,
      default: 5,
    },
    nextRetryAt: {
      type: Date,
      default: null,
    },
    deliveryRecipients: {
      type: [deliveryRecipientSchema],
      default: [],
    },
    sentAt: {
      type: Date,
      default: null,
    },
    sentCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
    errorLog: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  }
);

// Efficient due-email scans and expired-lease recovery.
scheduledEmailSchema.index({ status: 1, scheduledAt: 1 });
scheduledEmailSchema.index({ status: 1, nextRetryAt: 1 });
scheduledEmailSchema.index({ status: 1, processingLeaseUntil: 1 });

module.exports = mongoose.model("ScheduledEmail", scheduledEmailSchema);
