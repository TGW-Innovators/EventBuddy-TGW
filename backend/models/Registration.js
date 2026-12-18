const mongoose = require("mongoose");

const registrationSchema = new mongoose.Schema(
  {
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
      required: [true, "Event reference is required"],
    },
    participant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Participant reference is required"],
    },
    registrationType: {
      type: String,
      enum: ["solo", "team"],
      default: "solo",
    },
    teamName: {
      type: String,
      trim: true,
      default: "",
    },
    teamMembers: [
      {
        name: { type: String, required: true, trim: true },
        email: { type: String, required: true, lowercase: true, trim: true },
        status: {
          type: String,
          enum: ["pending", "accepted", "declined"],
          default: "pending",
        },
        user: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          default: null,
        },
      },
    ],
    status: {
      type: String,
      enum: ["pending", "registered", "cancelled", "waitlisted"],
      default: "registered",
    },
    registeredAt: {
      type: Date,
      default: Date.now,
    },
    waitlistedAt: {
      type: Date,
      default: null,
    },
    promotionOffer: {
      token: { type: String, default: null },
      promotedAt: { type: Date, default: null },
      expiresAt: { type: Date, default: null },
      confirmedAt: { type: Date, default: null },
      expiredAt: { type: Date, default: null },
    },
  },
  {
    timestamps: true,
  }
);

// Compound index: ensure a participant can only be the main registrant for an event once
registrationSchema.index({ event: 1, participant: 1 }, { unique: true });
registrationSchema.index({ event: 1, status: 1, waitlistedAt: 1, registeredAt: 1 });

module.exports = mongoose.model("Registration", registrationSchema);
