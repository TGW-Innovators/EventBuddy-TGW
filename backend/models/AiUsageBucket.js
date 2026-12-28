const mongoose = require("mongoose");

const AI_USAGE_FEATURES = [
  "all",
  "idea_generation",
  "form_generation",
  "teammate_suggestions",
  "ai_shortlisting",
];

const aiUsageBucketSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
    },
    scopeType: {
      type: String,
      enum: ["user", "event", "ip"],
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
      required: true,
    },
    windowStart: {
      type: Date,
      required: true,
    },
    windowEnd: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    requests: {
      type: Number,
      default: 0,
      min: 0,
    },
    tokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    reservedTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    actualTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastUsedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

aiUsageBucketSchema.index({ key: 1, windowStart: 1 }, { unique: true });
aiUsageBucketSchema.index({ scopeType: 1, scopeId: 1, windowStart: -1 });
aiUsageBucketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("AiUsageBucket", aiUsageBucketSchema);
module.exports.AI_USAGE_FEATURES = AI_USAGE_FEATURES;
