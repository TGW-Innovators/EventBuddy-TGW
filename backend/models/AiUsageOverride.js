const mongoose = require("mongoose");
const { AI_USAGE_FEATURES } = require("./AiUsageBucket");

const aiUsageOverrideSchema = new mongoose.Schema(
  {
    scopeType: {
      type: String,
      enum: ["user", "event"],
      required: true,
    },
    scopeId: {
      type: String,
      required: true,
      trim: true,
    },
    feature: {
      type: String,
      enum: AI_USAGE_FEATURES,
      default: "all",
    },
    maxRequests: {
      type: Number,
      default: null,
      min: 0,
      validate: {
        validator: (value) => value === null || value === undefined || Number.isInteger(value),
        message: "maxRequests must be a whole number.",
      },
    },
    maxTokens: {
      type: Number,
      default: null,
      min: 0,
      validate: {
        validator: (value) => value === null || value === undefined || Number.isInteger(value),
        message: "maxTokens must be a whole number.",
      },
    },
    bypass: {
      type: Boolean,
      default: false,
    },
    reason: {
      type: String,
      required: [true, "Override reason is required."],
      trim: true,
      minlength: [3, "Override reason must be at least 3 characters."],
      maxlength: [500, "Override reason must be at most 500 characters."],
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

aiUsageOverrideSchema.index(
  { scopeType: 1, scopeId: 1, feature: 1 },
  { unique: true }
);
aiUsageOverrideSchema.index({ expiresAt: 1 });

module.exports = mongoose.model("AiUsageOverride", aiUsageOverrideSchema);
