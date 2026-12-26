const mongoose = require("mongoose");

const roundScoreBreakdownSchema = new mongoose.Schema(
  {
    round: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Round",
      required: true,
    },
    roundOrder: {
      type: Number,
      required: true,
    },
    score: {
      type: Number,
      default: null,
    },
    scoreSource: {
      type: String,
      enum: ["ai", "manual_override", "none"],
      default: "none",
    },
  },
  { _id: false }
);

const decisionRecordSchema = new mongoose.Schema(
  {
    submission: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Submission",
      required: true,
    },
    participant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    registration: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Registration",
      default: null,
    },
    effectiveScore: {
      type: Number,
      default: null,
    },
    scoringMode: {
      type: String,
      enum: ["elimination", "accumulative"],
      required: true,
    },
    threshold: {
      type: Number,
      required: true,
    },
    outcome: {
      type: String,
      enum: ["qualified", "eliminated", "skipped", "preserved_override"],
      required: true,
    },
    reason: {
      type: String,
      required: true,
    },
    scoreSource: {
      type: String,
      enum: ["ai", "manual_override", "accumulative_mean", "none"],
      default: "none",
    },
    scoreTimestamp: {
      type: Date,
      default: null,
    },
    roundScores: {
      type: [roundScoreBreakdownSchema],
      default: [],
    },
    previousStatus: {
      type: String,
      default: null,
    },
    nextStatus: {
      type: String,
      default: null,
    },
    manualOverridePreserved: {
      type: Boolean,
      default: false,
    },
    decidedAt: {
      type: Date,
      required: true,
    },
  },
  { _id: false }
);

const roundAdvancementSchema = new mongoose.Schema(
  {
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
      required: true,
    },
    round: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Round",
      required: true,
    },
    roundOrder: {
      type: Number,
      required: true,
    },
    scoringMode: {
      type: String,
      enum: ["elimination", "accumulative"],
      required: true,
    },
    autoAdvanceThreshold: {
      type: Number,
      min: 0,
      max: 100,
      required: true,
    },
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: ["in_progress", "completed", "failed"],
      default: "in_progress",
    },
    leaseOwnerToken: {
      type: String,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    lastHeartbeatAt: {
      type: Date,
      default: null,
    },
    fingerprint: {
      type: String,
      default: null,
    },
    summary: {
      totalSubmissions: { type: Number, default: 0 },
      qualifiedCount: { type: Number, default: 0 },
      eliminatedCount: { type: Number, default: 0 },
      skippedCount: { type: Number, default: 0 },
      preservedOverrideCount: { type: Number, default: 0 },
      updatedCount: { type: Number, default: 0 },
    },
    decisions: {
      type: [decisionRecordSchema],
      default: [],
    },
    executedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Enforces at most one in-flight progression execution per round across processes.
roundAdvancementSchema.index(
  { round: 1 },
  { unique: true, partialFilterExpression: { status: "in_progress" } }
);
roundAdvancementSchema.index({ round: 1, status: 1, executedAt: -1 });
roundAdvancementSchema.index({ event: 1, round: 1, createdAt: -1 });

module.exports = mongoose.model("RoundAdvancement", roundAdvancementSchema);
