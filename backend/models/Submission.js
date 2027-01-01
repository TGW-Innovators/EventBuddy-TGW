const mongoose = require("mongoose");

const screeningDeadLetterMetaSchema = new mongoose.Schema(
  {
    attempts: { type: Number, default: null },
    lastErrorCode: { type: String, default: null },
    lastErrorStatus: { type: Number, default: null },
    failedAt: { type: Date, default: null },
    idempotencyKey: { type: String, default: null },
  },
  { _id: false }
);

const submissionSchema = new mongoose.Schema(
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
    registration: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Registration",
    },
    track: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Track",
      default: null,
    },
    teamName: {
      type: String,
      default: "",
      trim: true,
    },
    teamMembers: [
      {
        name: { type: String, trim: true },
        email: { type: String, trim: true, lowercase: true },
      },
    ],
    projectTitle: {
      type: String,
      required: [true, "Project title is required"],
      trim: true,
    },
    projectDescription: {
      type: String,
      required: [true, "Project description is required"],
      trim: true,
    },
    repoUrl: {
      type: String,
      default: "",
      trim: true,
    },
    demoUrl: {
      type: String,
      default: "",
      trim: true,
    },
    videoUrl: {
      type: String,
      default: "",
      trim: true,
    },
    round: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Round",
      default: null,
    },
    fileUrl: {
      type: String,
      default: "",
    },
    fileName: {
      type: String,
      default: "",
    },
    fileSize: {
      type: Number,
      default: 0,
    },
    fileType: {
      type: String,
      default: "",
    },
    aiScorecard: {
      criterionScores: [
        {
          criterion: { type: String },
          score: { type: Number },
          weight: { type: Number },
          comment: { type: String },
        },
      ],
      weightedScore: { type: Number, default: null },
      strengths: [{ type: String }],
      improvements: [{ type: String }],
      originalityScore: { type: Number, default: null },
      recommendation: {
        type: String,
        enum: ["ADVANCE", "BORDERLINE", "ELIMINATE", "PENDING"],
        default: "PENDING",
      },
    },
    judgeOverrides: [
      {
        judge: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        judgeName: { type: String },
        criterionScores: [
          {
            criterion: { type: String },
            score: { type: Number },
          },
        ],
        finalScore: { type: Number },
        feedback: { type: String },
        reason: { type: String },
        overriddenAt: { type: Date, default: Date.now },
      },
    ],
    status: {
      type: String,
      enum: ["screening_pending", "screening", "screened", "submitted", "under_review", "shortlisted", "rejected", "winner"],
      default: "screening_pending",
    },
    extractedText: {
      type: String,
      default: "",
    },
    aiAnalysis: {
      technicalScore: { type: Number, min: 1, max: 10, default: null },
      designScore: { type: Number, min: 1, max: 10, default: null },
      viabilityScore: { type: Number, min: 1, max: 10, default: null },
      noveltyScore: { type: Number, min: 1, max: 10, default: null },
      overallScore: { type: Number, min: 1, max: 10, default: null },
      domain: { type: String, default: "" },
      trackMatch: { type: String, default: "" },
      summary: { type: String, default: "" },
      strengths: [{ type: String }],
      weaknesses: [{ type: String }],
      shortlistRecommendation: { type: Boolean, default: false },
      shortlistReason: { type: String, default: "" },
      screenedAt: { type: Date, default: null },
      screeningRunId: { type: String, default: null },
      rubricSnapshot: {
        type: new mongoose.Schema(
          {
            source: {
              type: String,
              enum: ["round", "event", "default"],
            },
            roundId: { type: String, default: null },
            eventId: { type: String, default: null },
            version: { type: String, default: null },
            criteria: [
              {
                _id: false,
                name: { type: String },
                description: { type: String, default: "" },
                weight: { type: Number },
              },
            ],
            resolvedAt: { type: Date, default: null },
          },
          { _id: false }
        ),
        default: null,
      },
      screeningHistory: { type: Array, default: [] }
    },
    shortlistStatus: {
      type: String,
      enum: ["pending", "shortlisted", "rejected"],
      default: "pending",
    },
    manualDecision: {
      status: {
        type: String,
        enum: ["shortlisted", "rejected", "winner", null],
        default: null,
      },
      decidedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      decidedAt: {
        type: Date,
        default: null,
      },
    },
    aiScore: {
      type: Number,
      min: 0,
      max: 100,
      default: null,
    },
    aiFeedback: {
      type: String,
      default: null,
    },
    aiDomains: {
      technical: { type: Number, default: null },
      design: { type: Number, default: null },
      viability: { type: Number, default: null }
    },
    aiProcessedAt: {
      type: Date,
      default: null,
    },
    // Screening lifecycle is tracked separately from the organizer-facing
    // submission status so failed AI jobs remain visible and retryable.
    screeningStatus: {
      type: String,
      enum: ["queued", "processing", "completed", "failed"],
      default: function () {
        if (this.aiProcessedAt || this.status === "screened") return "completed";
        if (this.status === "screening") return "processing";
        if (this.status === "screening_pending") return "queued";
        return null;
      },
    },
    screeningAttempts: {
      type: Number,
      min: 0,
      default: 0,
    },
    screeningClaimedAt: {
      type: Date,
      default: null,
    },
    screeningLeaseToken: {
      type: String,
      default: null,
    },
    screeningRetryAt: {
      type: Date,
      default: null,
    },
    screeningLastError: {
      type: String,
      default: null,
    },
    screeningFailedAt: {
      type: Date,
      default: null,
    },
    // Idempotency metadata used to deduplicate repeated screening enqueues.
    screeningIdempotencyKey: {
      type: String,
      default: null,
    },
    screeningRubricVersion: {
      type: String,
      default: null,
    },
    // Persistent dead-letter state for jobs that exhausted their retry budget.
    // screeningStatus intentionally stays "failed" so existing progression and
    // shortlist logic keeps working; these fields add recovery metadata.
    screeningDeadLetter: {
      type: Boolean,
      default: false,
    },
    screeningDeadLetterAt: {
      type: Date,
      default: null,
    },
    screeningDeadLetterReason: {
      type: String,
      default: null,
    },
    screeningDeadLetterMeta: {
      type: screeningDeadLetterMetaSchema,
      default: null,
    },
    submittedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

// Submission cardinality: one submission per participant per round of an event.
// Submissions without a round (round: null) are event-level: one per participant per event.
submissionSchema.index({ event: 1, participant: 1, round: 1 }, { unique: true });
// One submission per confirmed registration (team or solo) per round of an event. The partial
// index leaves legacy submissions without a registration reference out of the constraint.
submissionSchema.index(
  { event: 1, registration: 1, round: 1 },
  { unique: true, partialFilterExpression: { registration: { $exists: true } } }
);
// Partial index covering only submissions that actually carry an idempotency key.
submissionSchema.index(
  { screeningIdempotencyKey: 1 },
  { partialFilterExpression: { screeningIdempotencyKey: { $type: "string" } } }
);

module.exports = mongoose.model("Submission", submissionSchema);
