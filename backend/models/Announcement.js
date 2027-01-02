const mongoose = require("mongoose");

const announcementEmailRecipientSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    name: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["queued", "sent", "failed", "skipped"],
      default: "queued",
    },
    lastError: {
      type: String,
      default: "",
    },
    sentAt: {
      type: Date,
      default: null,
    },
  },
  { _id: false }
);

const announcementEmailDeliverySchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: [
        "not_requested",
        "queued",
        "sending",
        "completed",
        "partial_failure",
        "failed",
      ],
      default: "not_requested",
    },
    concurrencyLimit: {
      type: Number,
      default: null,
    },
    totalRecipients: {
      type: Number,
      default: 0,
    },
    queuedCount: {
      type: Number,
      default: 0,
    },
    sentCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    errorSummary: {
      type: String,
      default: "",
    },
    processingToken: {
      type: String,
      default: null,
      select: false,
    },
    processingClaimedAt: {
      type: Date,
      default: null,
    },
    processingLeaseUntil: {
      type: Date,
      default: null,
    },
    recipients: {
      type: [announcementEmailRecipientSchema],
      default: [],
    },
  },
  { _id: false }
);

const announcementSchema = new mongoose.Schema(
  {
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
      required: [true, "Event reference is required"],
    },
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Author reference is required"],
    },
    title: {
      type: String,
      required: [true, "Announcement title is required"],
      trim: true,
      maxlength: [200, "Title cannot exceed 200 characters"],
    },
    body: {
      type: String,
      required: [true, "Announcement body is required"],
      trim: true,
    },
    priority: {
      type: String,
      enum: ["normal", "important", "urgent"],
      default: "normal",
    },
    isPinned: {
      type: Boolean,
      default: false,
    },
    visibleTo: {
      type: String,
      enum: ["all", "registered", "shortlisted"],
      default: "registered",
    },
    // Delivery tracking for immediate announcement emails. Optional so existing
    // announcements remain valid without a migration.
    emailDelivery: {
      type: announcementEmailDeliverySchema,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
  }
);

// Efficient recovery scans for queued and expired-lease announcement emails.
announcementSchema.index({
  "emailDelivery.status": 1,
  "emailDelivery.processingLeaseUntil": 1,
});

// Serves the pinned-first, newest-first feed pages without an in-memory sort.
announcementSchema.index({ event: 1, isPinned: -1, createdAt: -1, _id: -1 });

module.exports = mongoose.model("Announcement", announcementSchema);
