const mongoose = require("mongoose");

const roundSchema = new mongoose.Schema(
  {
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
      required: [true, "Event reference is required"],
    },
    name: {
      type: String,
      required: [true, "Round name is required"],
      trim: true,
      maxlength: [100, "Round name cannot exceed 100 characters"],
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    roundType: {
      type: String,
      enum: ["online", "offline", "hybrid", "shortlist", "finals", "other"],
      default: "online",
    },
    order: {
      type: Number,
      default: 1,
    },
    startDate: {
      type: Date,
      default: null,
    },
    endDate: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["upcoming", "active", "completed", "cancelled"],
      default: "upcoming",
    },
    timer: {
      revision: { type: Number, default: 0, min: 0 },
      pausedAt: { type: Number, default: null },
      offsetMs: { type: Number, default: 0, min: 0 },
    },
    schedulePaused: { type: Boolean, default: false },
    submissionDeadline: {
      type: Date,
      default: null,
    },
    maxParticipants: {
      type: Number,
      default: null,
      // null / 0 mean unlimited; positive integer caps occupied participant seats.
      min: [0, "Maximum participants cannot be negative"],
    },
    // Denormalized count of accepted participant seats (solo=1, team=teamMembers.length)
    // for submissions targeting this round; lazily initialized when first bounded.
    acceptedParticipantCount: {
      type: Number,
      default: null,
      min: 0,
    },
    isPublic: {
      type: Boolean,
      default: true,
    },
    rubrics: [
      {
        name: { type: String, required: true },
        weight: { type: Number, required: true, default: 25 },
        description: { type: String, default: "" },
      },
    ],
    submissionRequirements: {
      requireRepoUrl: { type: Boolean, default: true },
      requireDemoUrl: { type: Boolean, default: false },
      requireVideoUrl: { type: Boolean, default: false },
      requirePitchDeck: { type: Boolean, default: false },
    },
    autoAdvanceThreshold: {
      type: Number,
      default: 75,
    },
    scoringMode: {
      type: String,
      enum: ["elimination", "accumulative"],
      default: "elimination",
    },
  },
  {
    timestamps: true,
  }
);

// Ensure round order is unique per event
roundSchema.index({ event: 1, order: 1 }, { unique: true });

roundSchema.index({ status: 1, startDate: 1 });
roundSchema.index({ status: 1, endDate: 1 });

// Ensure round dates are logically ordered before saving
roundSchema.pre("validate", function () {
  if (this.startDate && this.endDate && this.startDate >= this.endDate) {
    this.invalidate("endDate", "Round end date must occur after the start date.");
  }

  if (
    this.submissionDeadline &&
    this.endDate &&
    this.submissionDeadline > this.endDate
  ) {
    this.invalidate(
      "submissionDeadline",
      "Submission deadline must be at or before the round end date."
    );
  }
});

module.exports = mongoose.model("Round", roundSchema);
