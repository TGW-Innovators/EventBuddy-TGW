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
      enum: ["pending", "registered", "cancelled", "waitlisted", "offered"],
      default: "registered",
    },
    registeredAt: {
      type: Date,
      default: Date.now,
    },
    promotionExpiresAt: { type: Date, default: null },
    promotionToken: { type: String, default: null, select: false },
    waitlistedAt: {
      type: Date,
      default: null,
    },
    // Event day attendance, one record per participant. attendeeKey is the
    // solo participant id or the accepted team member subdocument id, so a
    // team leader stored as an accepted member is counted exactly once.
    // Uniqueness of attendeeKey inside this array is enforced by the atomic
    // check in update filter, which only pushes when the key is absent.
    checkIns: [
      {
        attendeeKey: { type: String, required: true, trim: true },
        name: { type: String, trim: true, default: "" },
        email: { type: String, lowercase: true, trim: true, default: "" },
        checkedInAt: { type: Date, required: true },
        checkedInBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          required: true,
        },
      },
    ],
  },
  {
    timestamps: true,
  }
);

// Compound index: ensure a participant can only be the main registrant for an event once
registrationSchema.index({ event: 1, participant: 1 }, { unique: true });
// _id completes the FIFO waitlist order; without it every page would load and sort the whole queue
registrationSchema.index({ event: 1, status: 1, waitlistedAt: 1, registeredAt: 1, _id: 1 });

registrationSchema.index({ status: 1, promotionExpiresAt: 1 });

module.exports = mongoose.model("Registration", registrationSchema);
