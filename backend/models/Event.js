const mongoose = require("mongoose");
const { MAX_TEAM_SIZE } = require("../constants/teamSize");

const eventSchema = new mongoose.Schema(
  {
    organizer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Organizer ID is required"],
    },
    title: {
      type: String,
      required: [true, "Event title is required"],
      trim: true,
    },
    description: {
      type: String,
      required: [true, "Event description is required"],
      trim: true,
    },
    category: {
      type: String,
      enum: ["hackathon", "seminar", "conference", "workshop", "competition", "other"],
      default: "other",
    },
    eventType: {
      type: String,
      enum: ["virtual", "physical", "hybrid"],
      default: "physical",
    },
    location: {
      type: String,
      trim: true,
      default: "",
    },
    virtualLink: {
      type: String,
      trim: true,
      default: "",
    },
    bannerUrl: {
      type: String,
      default: "",
    },
    registrationStart: {
      type: Date,
      default: null,
    },
    registrationEnd: {
      type: Date,
      default: null,
    },
    eventStart: {
      type: Date,
      required: [true, "Event start date is required"],
    },
    eventEnd: {
      type: Date,
      required: [true, "Event end date is required"],
    },
    submissionDeadline: {
      type: Date,
      default: null,
    },
    maxParticipants: {
      type: Number,
      default: null,
      // null / 0 mean unlimited capacity; reject anything negative or
      // fractional so planning and seat reservation agree on semantics.
      min: [0, "Maximum participants cannot be negative"],
      validate: {
        validator: (value) =>
          value === null || value === undefined || Number.isInteger(value),
        message: "Maximum participants must be a whole number",
      },
    },
    // Denormalized seat counter, lazily initialized from confirmed registrations.
    registeredParticipantCount: {
      type: Number,
      default: null,
      min: 0,
    },
    // Serializes concurrent capacity decisions within MongoDB transactions.
    registrationRevision: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ["draft", "published", "ongoing", "completed", "cancelled"],
      default: "draft",
    },
    visibility: {
      type: String,
      enum: ["public", "private"],
      default: "public",
    },
    allowSolo: {
      type: Boolean,
      default: true,
    },
    allowTeam: {
      type: Boolean,
      default: true,
    },
    minTeamSize: {
  type: Number,
  default: 1,
  min: [1, "Minimum team size must be at least 1"],
  validate: {
    validator: Number.isInteger,
    message: "Minimum team size must be a whole number",
  },
},
maxTeamSize: {
  type: Number,
  default: 4,
  min: [1, "Maximum team size must be at least 1"],
  max: [MAX_TEAM_SIZE, `Maximum team size cannot exceed ${MAX_TEAM_SIZE}`],
  validate: {
    validator: Number.isInteger,
    message: "Maximum team size must be a whole number",
  },
},
    trackCount: {
      type: Number,
      default: 0,
    },
    // D2: Custom evaluation rubric per event
    evaluationCriteria: [
      {
        name: { type: String, trim: true },
        description: { type: String, trim: true, default: "" },
        weight: { type: Number, min: 0, max: 100, default: 25 },
      }
    ],
    // D8: Judge panel — invited judges for manual review
    judges: [
      {
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        email: { type: String, trim: true, lowercase: true },
        name: { type: String, trim: true },
        invitedAt: { type: Date, default: Date.now },
      }
    ],
    // Explicitly authorized event day check in volunteers. Only the event
    // owner or a platform admin can change this list, and volunteers can
    // check attendees in and undo check ins for this event only.
    checkInVolunteers: [
      {
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        email: { type: String, trim: true, lowercase: true, required: true },
        name: { type: String, trim: true, default: "" },
        addedAt: { type: Date, default: Date.now },
      }
    ],
    locationGeo: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },
      coordinates: {
        type: [Number], // [lng, lat]
        default: [0, 0],
      },
    },
  },
  {
    timestamps: true,
  }
);

eventSchema.index({ locationGeo: "2dsphere" });

// Helper validation: Ensure dates are logically ordered before saving
eventSchema.pre("validate", function (next) {
  if (this.eventStart && this.eventEnd && this.eventStart >= this.eventEnd) {
    this.invalidate("eventEnd", "Event end date must occur after the start date.");
  }
  
  if (this.registrationStart && this.registrationEnd && this.registrationStart >= this.registrationEnd) {
    this.invalidate("registrationEnd", "Registration end date must occur after the registration start date.");
  }

  if (this.registrationEnd && this.eventStart && this.registrationEnd > this.eventStart) {
    this.invalidate("registrationEnd", "Registration must conclude before the event start date.");
  }

  if (this.submissionDeadline && this.eventEnd && this.submissionDeadline > this.eventEnd) {
    this.invalidate("submissionDeadline", "Submission deadline must conclude before the event end date.");
  }

  if (!this.allowSolo && !this.allowTeam) {
    this.invalidate("allowSolo", "You must allow either Solo or Team participation.");
    this.invalidate("allowTeam", "You must allow either Solo or Team participation.");
  }

  if (this.allowTeam && this.minTeamSize && this.maxTeamSize && this.minTeamSize > this.maxTeamSize) {
    this.invalidate("maxTeamSize", "Maximum team size cannot be smaller than minimum team size.");
  }

  if (typeof next === "function") next();
});

module.exports = mongoose.model("Event", eventSchema);
