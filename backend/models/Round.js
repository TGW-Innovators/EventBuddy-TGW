const mongoose = require("mongoose");
const {
  validateAndNormalizeRoundRubrics,
} = require("../utils/roundRubricValidation");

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
      validate: {
        // Unchanged values are skipped so older rounds can still be saved.
        validator(value) {
          if (!this.isNew && !this.isModified?.("order")) return true;
          return Number.isSafeInteger(value) && value > 0;
        },
        message: "Round order must be a positive integer.",
      },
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
      validate: {
        // Unchanged values are skipped so older rounds can still be saved.
        validator(value) {
          if (!this.isNew && !this.isModified?.("maxParticipants")) return true;
          return (
            value === null ||
            value === undefined ||
            (Number.isSafeInteger(value) && value >= 0)
          );
        },
        message: "Maximum participants must be a whole number.",
      },
    },
    // Denormalized count of accepted participant seats (solo=1, team=teamMembers.length)
    // for submissions targeting this round; lazily initialized on reservation or a bounded edit.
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
        name: {
          type: String,
          trim: true,
        },
        weight: {
          type: Number,
        },
        description: {
          type: String,
          default: "",
          trim: true,
        },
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
      min: [0, "autoAdvanceThreshold must be at least 0"],
      max: [100, "autoAdvanceThreshold must be at most 100"],
      validate: {
        validator: (value) => value === undefined || Number.isFinite(value),
        message: "autoAdvanceThreshold must be a finite number between 0 and 100",
      },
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

  // Only enforce rubric rules on new documents or when rubrics change so legacy
  // rounds can update unrelated fields (e.g. status, endDate) cleanly.
  if (this.isNew || this.isModified("rubrics")) {
    const rubricValidation = validateAndNormalizeRoundRubrics(
      this.rubrics === undefined ? [] : this.rubrics
    );
    if (!rubricValidation.valid) {
      for (const err of rubricValidation.errors) {
        this.invalidate(err.field, err.message);
      }
    } else if (
      Array.isArray(this.rubrics) &&
      Array.isArray(rubricValidation.value)
    ) {
      rubricValidation.value.forEach((criterion, index) => {
        if (this.rubrics[index]) {
          this.rubrics[index].name = criterion.name;
          this.rubrics[index].description = criterion.description;
          this.rubrics[index].weight = criterion.weight;
        }
      });
    }
  }
});

module.exports = mongoose.model("Round", roundSchema);
