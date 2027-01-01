const express = require("express");
const { isObjectIdOrHexString } = require("mongoose");
const { z } = require("zod");
const router = express.Router();
const Submission = require("../models/Submission");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Track = require("../models/Track");
const Round = require("../models/Round");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const {
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  parsePaginationQuery,
} = require("../utils/pagination");
const { upload, optionalValidateFileContent } = require("../middlewares/fileUpload");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const aiService = require("../utils/aiService");
const {
  isSubmissionShortlisted,
  applySubmissionStatusTransition,
  isEligibleForAiShortlist,
} = require("../utils/shortlistEligibility");
const {
  buildNextScreeningHistory,
} = require("../utils/screeningHistory");
const { validateSubmissionAgainstRound } = require("../utils/roundRequirements");
const { sendMailHelper } = require("../utils/emailService");
const {
  getRegistrationSeatCount,
  getSubmissionSeatCount,
  hasUnlimitedCapacity,
  reserveRoundSeats,
  releaseRoundSeats,
} = require("../utils/roundCapacity");

const ROUND_CLOSED_STATUSES = new Set(["completed", "cancelled"]);
const VALID_SUBMISSION_STATUSES = [
  "screening_pending",
  "screened",
  "submitted",
  "under_review",
  "shortlisted",
  "rejected",
  "winner",
];
const updateSubmissionStatusSchema = z.object({
  status: z.enum(VALID_SUBMISSION_STATUSES, {
    errorMap: () => ({
      message: `Status must be one of: ${VALID_SUBMISSION_STATUSES.join(", ")}`,
    }),
  }),
});

// Arrays and objects from the query string fail the string check, so only a plain ID reaches MongoDB.
const belongsToEvent = async (Model, id, eventId) =>
  typeof id === "string" &&
  isObjectIdOrHexString(id) &&
  (await Model.exists({ _id: { $eq: id }, event: eventId })) !== null;

// Lazy load export libraries
let ExcelJS = null;
let PDFDocument = null;

try {
  ExcelJS = require("exceljs");
} catch (e) {}

try {
  PDFDocument = require("pdfkit");
} catch (e) {}

// @route   POST /api/submissions/event/:eventId
// @desc    Submit a project file for an event (Participant only, must be registered)
router.post(
  "/event/:eventId",
  protect,
  authorize("participant"),
  upload.single("file"),
  optionalValidateFileContent,
  async (req, res, next) => {
    let roundKey = null;
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      // Must be published or ongoing
      if (!["published", "ongoing"].includes(event.status)) {
        return next(new AppError("This event is not currently accepting submissions.", 400));
      }

      // Check submission deadline
      if (event.submissionDeadline && new Date(event.submissionDeadline) < new Date()) {
        return next(new AppError("The submission deadline for this event has passed.", 400));
      }

      // Verify participant is registered (either as leader or teammate)
      const registration = await Registration.findOne({
        event: event._id,
        $or: [
          { participant: req.user._id },
          { "teamMembers.email": req.user.email }
        ],
        status: "registered",
      });

      if (!registration) {
        return next(
          new AppError("You must have a confirmed registration for this event before submitting.", 403)
        );
      }

      const { projectTitle, projectDescription, trackId, repoUrl, demoUrl, videoUrl, roundId } = req.body;

      if (!projectTitle || !projectDescription) {
        return next(new AppError("Project title and description are required.", 400));
      }

      if (trackId != null && trackId !== "") {
        if (typeof trackId !== "string" || !isObjectIdOrHexString(trackId)) {
          return next(new AppError("Invalid track for this event.", 400));
        }
        if (!(await Track.exists({ _id: { $eq: trackId }, event: event._id }))) {
          return next(new AppError("Invalid track for this event.", 400));
        }
      }

      let selectedRound = null;
      if (roundId != null && roundId !== "") {
        if (typeof roundId !== "string" || !isObjectIdOrHexString(roundId)) {
          return next(new AppError("Invalid round for this event.", 400));
        }
        const round = await Round.findOne(
          { _id: { $eq: roundId }, event: event._id },
          "status submissionDeadline maxParticipants acceptedParticipantCount submissionRequirements"
        ).lean();
        if (!round) {
          return next(new AppError("Invalid round for this event.", 400));
        }
        if (ROUND_CLOSED_STATUSES.has(round.status)) {
          return next(new AppError("This round is not accepting submissions.", 400));
        }
        if (round.submissionDeadline && new Date(round.submissionDeadline) < new Date()) {
          return next(new AppError("The submission deadline for this round has passed.", 400));
        }
        selectedRound = round;
        roundKey = roundId;
      }

      const deliverableCheck = validateSubmissionAgainstRound(selectedRound, {
        repoUrl,
        demoUrl,
        videoUrl,
        hasFile: Boolean(req.file),
      });
      if (deliverableCheck.error) {
        return next(new AppError(deliverableCheck.error, 400));
      }

      // Submission cardinality: one submission per participant/team per round of an event.
      // Submissions without a round are event-level: one per participant/team per event.
      const duplicateSubmissionMessage = roundKey
        ? "A submission already exists for this round from this team or competitor. Please delete the existing submission to upload a new one."
        : "A submission already exists for this team or competitor. Please delete the existing submission to upload a new one.";
      const existingSubmission = await Submission.findOne({
        event: event._id,
        round: roundKey,
        $or: [
          ...(registration._id ? [{ registration: registration._id }] : []),
          { participant: req.user._id },
          { participant: registration.participant },
          { "teamMembers.email": req.user.email },
          ...(registration.registrationType === "team"
            ? [
                { "teamMembers.email": { $in: registration.teamMembers.map(m => m.email) } }
              ]
            : [])
        ]
      });

      if (existingSubmission) {
        return next(new AppError(duplicateSubmissionMessage, 400));
      }

      // Atomically reserve participant seats for bounded rounds before uploading any file
      // so concurrent submissions racing past capacity never leave orphan uploads.
      let reservedRoundSeats = 0;
      if (selectedRound && !hasUnlimitedCapacity(selectedRound.maxParticipants)) {
        const requestedSeats = getRegistrationSeatCount(registration);
        const reserved = await reserveRoundSeats(roundKey, requestedSeats, selectedRound);
        if (!reserved) {
          return next(
            new AppError("This round has reached its maximum participant capacity.", 409)
          );
        }
        reservedRoundSeats = requestedSeats;
      }

      // Upload file via storage service only after request validation & capacity reservation succeed
      let fileUrl = "";
      if (req.file) {
        try {
          fileUrl = await storageService.upload(req.file, "submissions");
        } catch (uploadErr) {
          if (reservedRoundSeats > 0) {
            await releaseRoundSeats(roundKey, reservedRoundSeats).catch((relErr) => {
              console.error("Failed to release round seats after upload failure:", relErr?.message || relErr);
            });
          }
          throw uploadErr;
        }
      }
      const fileName = req.file ? req.file.originalname : "";
      const fileSize = req.file ? req.file.size : 0;
      const fileType = req.file ? req.file.originalname.split(".").pop().toLowerCase() : "";

      // Pull team details directly from registration record
      const submissionTeamName = registration.registrationType === "team" ? registration.teamName : "";
      const submissionTeamMembers = registration.registrationType === "team" 
        ? registration.teamMembers.map(m => ({ name: m.name, email: m.email }))
        : [];

      let submission;
      try {
        submission = await Submission.create({
          event: event._id,
          participant: req.user._id,
          registration: registration._id,
          track: trackId || null,
          round: roundKey,
          teamName: submissionTeamName,
          teamMembers: submissionTeamMembers,
          projectTitle,
          projectDescription,
          repoUrl: repoUrl || "",
          demoUrl: demoUrl || "",
          videoUrl: videoUrl || "",
          fileUrl,
          fileName,
          fileSize,
          fileType,
          status: "screening_pending"
        });
      } catch (createErr) {
        if (reservedRoundSeats > 0) {
          await releaseRoundSeats(roundKey, reservedRoundSeats).catch((relErr) => {
            console.error("Failed to release round seats after submission failure:", relErr?.message || relErr);
          });
        }
        if (fileUrl) {
          await storageService.delete(fileUrl).catch((delErr) => {
            console.error("Failed to clean up orphaned submission upload:", delErr?.message || delErr);
          });
        }
        if (createErr?.code === 11000) {
          // Lost a uniqueness race for the same round (participant or registration index).
          return next(new AppError(duplicateSubmissionMessage, 400));
        }
        throw createErr;
      }

      // Trigger background screening process
      const enqueueResult = await screeningQueue.enqueue(submission._id, {
        roundId: submission.round ? submission.round.toString() : undefined,
        evaluationCriteria: event.evaluationCriteria,
      });
      const screeningEnqueued = !isEnqueueFailure(enqueueResult);
      if (!screeningEnqueued) {
        console.error(
          "[Submissions] Failed to enqueue screening for submission:",
          submission._id,
          enqueueResult.error || enqueueResult.reason || enqueueResult
        );
      }

      // Send confirmation email
      try {
        const { submissionConfirmationTemplate } = require("../templates/emails/emailTemplates");
        const mailHtml = submissionConfirmationTemplate({
          name: req.user.name,
          projectTitle,
          eventTitle: event.title,
          submittedAt: new Date().toUTCString(),
          submissionId: submission._id.toString(),
        });

        sendMailHelper({
          to: req.user.email,
          subject: `[EventBuddy] Submission Confirmed: ${projectTitle} for ${event.title}`,
          text: `Hello ${req.user.name},\n\nYour project "${projectTitle}" has been received for "${event.title}". AI screening is running.\n\nSubmission ID: ${submission._id}`,
          html: mailHtml,
        }).catch((e) => console.error("[Email Error]", e));
      } catch (emErr) {
        console.error("Failed to generate submission confirmation email:", emErr);
      }

      res.status(201).json({
        success: true,
        message: screeningEnqueued
          ? "Submission uploaded successfully! AI screening is now running in the background."
          : "Submission uploaded successfully, but AI screening could not be queued right now.",
        submission,
        screeningEnqueued,
      });
    } catch (err) {
      if (err.code === 11000) {
        return next(
          new AppError(
            roundKey
              ? "You already have a submission for this round."
              : "You already have a submission for this event.",
            400
          )
        );
      }
      next(err);
    }
  }
);

// @route   POST /api/submissions/:id/override
// @desc    Manual score and rubric override by organizer/judge with audit trail
router.post(
  "/:id/override",
  protect,
  authorize("organizer", "admin", "judge"),
  async (req, res, next) => {
    try {
      const { finalScore, criterionScores, feedback, reason } = req.body;
      const submission = await Submission.findById(req.params.id);
      if (!submission) return next(new AppError("Submission not found.", 404));

      const overrideRecord = {
        judge: req.user._id,
        judgeName: req.user.name,
        criterionScores: criterionScores || [],
        finalScore: finalScore !== undefined ? finalScore : submission.aiScore,
        feedback: feedback || "",
        reason: reason || "Manual evaluation adjustment",
        overriddenAt: new Date(),
      };

      submission.judgeOverrides.push(overrideRecord);
      if (finalScore !== undefined) {
        submission.aiScore = finalScore;
      }
      if (feedback) {
        submission.aiFeedback = feedback;
      }

      await submission.save();

      res.status(200).json({
        success: true,
        message: "Judge evaluation override saved.",
        submission,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/submissions/event/:eventId/advance-top
// @desc    Advance top N ranked submissions to shortlist / next round
router.post(
  "/event/:eventId/advance-top",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const { topN, notifyEmail } = req.body;
      const parsedCount = topN !== undefined ? parseInt(topN, 10) : 10;
      const count = Number.isInteger(parsedCount) && parsedCount >= 0 ? parsedCount : 10;

      const event = await Event.findById(eventId);
      if (!event) return next(new AppError("Event not found.", 404));

      if (
        req.user.role !== "admin" &&
        (!event.organizer || event.organizer.toString() !== req.user._id.toString())
      ) {
        return next(new AppError("Not authorized to manage submissions for this event.", 403));
      }

      // Only rank submissions whose AI screening completed successfully.
      // A numeric score alone is insufficient: re-screening may leave an old score
      // on a submission that is currently pending, processing, or failed.
      const topSubmissions =
        count > 0
          ? await Submission.find({
              event: eventId,
              status: {
                $in: ["screened", "under_review", "shortlisted", "winner"],
              },
              aiProcessedAt: { $ne: null },
              aiScore: {
                $type: "number",
                $gte: 0,
                $lte: 100,
              },
            })
              .populate("participant", "name email")
              .sort({ aiScore: -1, createdAt: 1 })
              .limit(count)
          : [];

      const topIds = topSubmissions.map((s) => s._id);
      const topIdSet = new Set(topIds.map((id) => id.toString()));

      // Identify previously shortlisted/winner submissions falling outside the recalculated top N
      const previouslyShortlisted = await Submission.find({
        event: eventId,
        $or: [
          { shortlistStatus: "shortlisted" },
          { status: { $in: ["shortlisted", "winner"] } },
        ],
      });
      const demotedSubmissions = previouslyShortlisted.filter(
        (s) => !topIdSet.has(s._id.toString())
      );

      if (topIds.length > 0) {
        await Submission.updateMany(
          { event: eventId, _id: { $in: topIds } },
          { $set: { shortlistStatus: "shortlisted", status: "shortlisted" } }
        );
      }

      if (demotedSubmissions.length > 0) {
        const demotedIds = demotedSubmissions.map((s) => s._id);
        await Submission.updateMany(
          { event: eventId, _id: { $in: demotedIds } },
          { $set: { shortlistStatus: "pending", status: "screened" } }
        );

        try {
          const { revokeShortlistAccessForRecord } = require("../socket");
          if (typeof revokeShortlistAccessForRecord === "function") {
            for (const demoted of demotedSubmissions) {
              await revokeShortlistAccessForRecord(demoted);
            }
          }
        } catch (revErr) {
          console.error("Socket revocation error on advance-top recalculation:", revErr);
        }
      }

      // Optionally dispatch shortlist results emails
      if (notifyEmail) {
        try {
          const { shortlistResultTemplate } = require("../templates/emails/emailTemplates");
          const emailPromises = topSubmissions.map((sub, idx) => {
            const mailHtml = shortlistResultTemplate({
              name: sub.participant?.name || "Competitor",
              projectTitle: sub.projectTitle,
              eventTitle: event.title,
              isShortlisted: true,
              rank: idx + 1,
              score: sub.aiScore ?? 85,
              nextSteps: "Please check your event dashboard for round 2 instructions and submission deadlines.",
            });

            return sendMailHelper({
              to: sub.participant?.email,
              subject: `🎉 Congratulations! Shortlisted for ${event.title}`,
              text: `Hello ${sub.participant?.name},\n\nYour project "${sub.projectTitle}" has been shortlisted (Rank #${idx + 1}) for ${event.title}!`,
              html: mailHtml,
            }).catch(console.error);
          });

          await Promise.all(emailPromises);
        } catch (eErr) {
          console.error("Failed to send shortlist emails:", eErr);
        }
      }

      res.status(200).json({
        success: true,
        message: `Successfully advanced top ${topSubmissions.length} submissions to shortlist!`,
        count: topSubmissions.length,
        shortlisted: topSubmissions,
      });
    } catch (err) {
      next(err);
    }
  }
);

function isEnqueueFailure(result) {
  return (
    Boolean(result) &&
    typeof result === "object" &&
    result.enqueued === false &&
    !result.deduplicated
  );
}

function enqueueFailureToAppError(result) {
  if (result?.reason === "active_screening") {
    return new AppError("AI screening is already in progress for this submission.", 409);
  }
  if (result?.reason === "not_found") {
    return new AppError("Submission not found.", 404);
  }
  return new AppError("Failed to queue AI screening for this submission.", 500);
}

async function queueSingleSubmissionScreening(req, res, next, successMessage) {
  try {
    const submission = await Submission.findById(req.params.id).populate("event");
    if (!submission) {
      return next(new AppError("Submission not found.", 404));
    }

    // Ownership check (or system admin)
    if (req.user.role !== "admin" && submission.event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to evaluate submissions for this event.", 403));
    }

    if (submission.status === "screening" && screeningQueue.hasActiveLease(submission)) {
      return next(new AppError("AI screening is already in progress for this submission.", 409));
    }

    const wasShortlisted = isSubmissionShortlisted(submission);
    const nextHistory =
      submission.status !== "screening" &&
      submission.aiAnalysis &&
      submission.aiAnalysis.screenedAt
        ? buildNextScreeningHistory(submission)
        : null;

    const filter =
      submission.status === "screening"
        ? { _id: submission._id, status: "screening", screeningLeaseToken: submission.screeningLeaseToken ?? null }
        : { _id: submission._id, status: { $ne: "screening" } };

    const updatedSubmission = await Submission.findOneAndUpdate(
      filter,
      {
        $set: {
          status: "screening_pending",
          shortlistStatus: "pending",
          screeningStatus: "queued",
          screeningAttempts: 0,
          screeningClaimedAt: null,
          screeningLeaseToken: null,
          screeningRetryAt: null,
          screeningLastError: null,
          screeningFailedAt: null,
          screeningDeadLetter: false,
          screeningDeadLetterAt: null,
          screeningDeadLetterReason: null,
          screeningDeadLetterMeta: null,
          manualDecision: {
            status: null,
            decidedBy: null,
            decidedAt: null,
          },
          ...(nextHistory !== null
            ? { "aiAnalysis.screeningHistory": nextHistory }
            : {}),
        },
      },
      { new: true }
    );

    if (!updatedSubmission) {
      return next(new AppError("AI screening is already in progress for this submission.", 409));
    }

    if (wasShortlisted) {
      try {
        const { revokeShortlistAccessForRecord } = require("../socket");
        if (typeof revokeShortlistAccessForRecord === "function") {
          await revokeShortlistAccessForRecord(updatedSubmission);
        }
      } catch (revErr) {
        console.error("Socket revocation error on screen reset:", revErr);
      }
    }

    const enqueueResult = await screeningQueue.enqueue(updatedSubmission._id, {
      force: true,
      roundId: updatedSubmission.round
        ? updatedSubmission.round.toString()
        : undefined,
      event: submission.event,
    });
    if (isEnqueueFailure(enqueueResult)) {
      return next(enqueueFailureToAppError(enqueueResult));
    }

    res.status(200).json({
      success: true,
      message: successMessage,
      submission: updatedSubmission,
    });
  } catch (err) {
    next(err);
  }
}

// @route   POST /api/submissions/:id/screen
// @desc    Run AI evaluation on a submission (Organizer only)
router.post(
  "/:id/screen",
  protect,
  authorize("organizer", "admin"),
  (req, res, next) =>
    queueSingleSubmissionScreening(
      req,
      res,
      next,
      "AI screening queued and processing in the background."
    )
);

// @route   POST /api/submissions/:id/re-screen
// @desc    Re-run AI evaluation on a submission (Organizer only)
router.post(
  "/:id/re-screen",
  protect,
  authorize("organizer", "admin"),
  (req, res, next) =>
    queueSingleSubmissionScreening(
      req,
      res,
      next,
      "AI screening reset. Re-evaluation is processing in the background."
    )
);

// @route   POST /api/submissions/event/:eventId/ai-shortlist
// @desc    Generate a shortlist of candidate finalists using natural language prompt (Organizer only)
router.post(
  "/event/:eventId/ai-shortlist",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      // Owner check (or system admin)
      if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to generate shortlists for this event.", 403));
      }

      const { prompt, updateStatus } = req.body;
      if (!prompt) {
        return next(new AppError("Please provide a prompt guiding shortlist criteria.", 400));
      }

      const allSubmissions = await Submission.find({ event: event._id });

      // Only successfully screened submissions with valid scores are eligible.
      const submissions = allSubmissions.filter(isEligibleForAiShortlist);

      const shortlistResult = await aiService.generateShortlistFromPrompt(submissions, prompt);

      // Accept only IDs returned by the AI that belong to eligible submissions.
      const eligibleIdSet = new Set(
        submissions.map((submission) => submission._id.toString())
      );

      const eligibleMatchedIds = [
        ...new Set(
          (shortlistResult.shortlistedIds || [])
            .map((id) => id.toString())
            .filter((id) => eligibleIdSet.has(id))
        ),
      ];

      if (updateStatus) {
        // Only eligible submissions can have their shortlist status changed.
        const matchedIds = eligibleMatchedIds;
        const matchedSet = new Set(matchedIds);

        const unmatchedEligibleIds = submissions
          .map((submission) => submission._id.toString())
          .filter((id) => !matchedSet.has(id));

        const demotedSubmissions = submissions.filter(
          (submission) =>
            isSubmissionShortlisted(submission) &&
            !matchedSet.has(submission._id.toString())
        );

        if (matchedIds.length > 0) {
          await Submission.updateMany(
            { event: event._id, _id: { $in: matchedIds } },
            { $set: { shortlistStatus: "shortlisted", status: "shortlisted" } }
          );
        }

        if (unmatchedEligibleIds.length > 0) {
          await Submission.updateMany(
            { event: event._id, _id: { $in: unmatchedEligibleIds } },
            { $set: { shortlistStatus: "rejected", status: "rejected" } }
          );
        }

        if (demotedSubmissions.length > 0) {
          try {
            const { revokeShortlistAccessForRecord } = require("../socket");
            if (typeof revokeShortlistAccessForRecord === "function") {
              for (const demoted of demotedSubmissions) {
                await revokeShortlistAccessForRecord(demoted);
              }
            }
          } catch (revErr) {
            console.error("Socket revocation error on AI shortlist update:", revErr);
          }
        }
      }

      // Refetch matches to return fresh status values
      const matchedSubmissions = await Submission.find({
        event: event._id,
        _id: { $in: eligibleMatchedIds }
      }).populate("participant", "name email").populate("track", "name");

      res.status(200).json({
        success: true,
        matchedCount: eligibleMatchedIds.length,
        rationale: shortlistResult.rationale,
        shortlisted: matchedSubmissions,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/submissions/event/:eventId/batch-screen
// @desc    Trigger AI screening for all submissions associated with the event (Organizer only)
router.post(
  "/event/:eventId/batch-screen",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      // Owner check (or system admin)
      if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to manage submissions for this event.", 403));
      }

      // Find all submissions for this event
      const submissions = await Submission.find({ event: event._id });
      if (submissions.length === 0) {
        return res.status(200).json({
          success: true,
          message: "No submissions found to screen.",
          count: 0
        });
      }

      // Atomically reset only records that have not already been claimed by
      // a worker. A second process may claim a submission after the event-wide
      // read above, so mutating and saving that stale document would allow a
      // duplicate worker claim.
      let enqueuedCount = 0;
      let skippedClaimedCount = 0;
      let failedCount = 0;
      const failed = [];

      for (const sub of submissions) {
        const transition = applySubmissionStatusTransition(sub, "screening_pending");
        const nextHistory =
          sub.status !== "screening" &&
          sub.aiAnalysis &&
          sub.aiAnalysis.screenedAt
            ? buildNextScreeningHistory(sub)
            : null;
        const queuedSubmission = await Submission.findOneAndUpdate(
          { _id: sub._id, status: { $ne: "screening" } },
          {
            $set: {
              status: "screening_pending",
              shortlistStatus: "pending",
              screeningStatus: "queued",
              screeningAttempts: 0,
              screeningClaimedAt: null,
              screeningLeaseToken: null,
              screeningRetryAt: null,
              screeningLastError: null,
              screeningFailedAt: null,
              screeningDeadLetter: false,
              screeningDeadLetterAt: null,
              screeningDeadLetterReason: null,
              screeningDeadLetterMeta: null,
              manualDecision: {
                status: null,
                decidedBy: null,
                decidedAt: null,
              },
              ...(nextHistory !== null
                ? { "aiAnalysis.screeningHistory": nextHistory }
                : {}),
            },
          },
          { new: true }
        );

        if (!queuedSubmission) {
          // Leave active or stale claims untouched; the lease scanner will
          // recover expired claims without racing a currently-running worker.
          skippedClaimedCount += 1;
          continue;
        }

        if (transition.lostShortlist) {
          try {
            const { revokeShortlistAccessForRecord } = require("../socket");
            if (typeof revokeShortlistAccessForRecord === "function") {
              await revokeShortlistAccessForRecord(sub);
            }
          } catch (revErr) {
            console.error("Socket revocation error on batch-screen reset:", revErr);
          }
        }
        const enqueueResult = await screeningQueue.enqueue(sub._id, {
          force: true,
          roundId: sub.round ? sub.round.toString() : undefined,
          evaluationCriteria: event.evaluationCriteria,
        });
        if (isEnqueueFailure(enqueueResult)) {
          if (enqueueResult.reason === "active_screening") {
            skippedClaimedCount += 1;
          } else {
            failedCount += 1;
            failed.push({
              submissionId: sub._id,
              reason: enqueueResult.reason || "enqueue_failed",
              error: enqueueResult.error || "Failed to enqueue submission.",
            });
          }
          continue;
        }
        enqueuedCount += 1;
      }

      const statusCode =
        enqueuedCount === 0 && failedCount > 0
          ? 500
          : enqueuedCount > 0 && failedCount > 0
            ? 207
            : 200;
      const responseBody = {
        success: failedCount === 0,
        message:
          statusCode === 500
            ? `Failed to enqueue ${failedCount} submission${failedCount === 1 ? "" : "s"} for AI screening.`
            : statusCode === 207
              ? `Enqueued ${enqueuedCount} submissions for AI screening, but failed to enqueue ${failedCount}.`
              : `Successfully enqueued ${enqueuedCount} submissions for AI screening.`,
        count: enqueuedCount,
        skippedClaimedCount,
        failedCount,
      };
      if (failedCount > 0) {
        responseBody.failed = failed;
      }
      res.status(statusCode).json(responseBody);
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/submissions/my-submissions
// @desc    List all submissions by the logged-in participant (including as team member)
router.get(
  "/my-submissions",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const submissions = await Submission.find({
        $or: [
          { participant: req.user._id },
          { "teamMembers.email": req.user.email.toLowerCase() }
        ]
      })
        .populate({
          path: "event",
          select: "title category status eventStart eventEnd",
        })
        .populate("track", "name")
        .sort({ submittedAt: -1 });

      res.status(200).json({
        success: true,
        submissions,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/submissions/event/:eventId
// @desc    List submissions for an event, optionally of one round and/or track (Organizer only, owner check)
router.get(
  "/event/:eventId",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }
      if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to view submissions for this event.", 403));
      }

      const pagination = parsePaginationQuery(req.query, {
        defaultLimit: DEFAULT_LIST_PAGE_SIZE,
        maxLimit: MAX_LIST_PAGE_SIZE,
      });
      if (pagination.error) {
        return next(new AppError(pagination.error, 400));
      }
      const { page, limit, skip } = pagination;

      const { roundId = "", trackId = "" } = req.query;
      if (roundId !== "" && !(await belongsToEvent(Round, roundId, event._id))) {
        return next(new AppError("Invalid round for this event.", 400));
      }
      if (trackId !== "" && !(await belongsToEvent(Track, trackId, event._id))) {
        return next(new AppError("Invalid track for this event.", 400));
      }

      const filter = { event: event._id };
      if (roundId) filter.round = { $eq: roundId };
      if (trackId) filter.track = { $eq: trackId };

      const totalCount = await Submission.countDocuments(filter);
      const submissions = await Submission.find(filter)
        .populate("participant", "name email avatar")
        .populate("round", "name")
        .populate("track", "name")
        .sort({ submittedAt: -1 })
        .skip(skip)
        .limit(limit);

      res.status(200).json({
        success: true,
        submissions,
        totalPages: Math.ceil(totalCount / limit),
        currentPage: page,
        totalCount
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   PUT /api/submissions/:id/status
// @desc    Update submission status (Organizer only, event owner check)
router.put(
  "/:id/status",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      if (!isObjectIdOrHexString(req.params.id)) {
        return next(new AppError("Invalid submission ID.", 400));
      }

      const parsed = updateSubmissionStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new AppError(
            parsed.error.issues[0]?.message ||
              `Status must be one of: ${VALID_SUBMISSION_STATUSES.join(", ")}`,
            400
          )
        );
      }

      const { status } = parsed.data;

      const submission = await Submission.findById(req.params.id).populate("event").populate("participant");
      if (!submission) {
        return next(new AppError("Submission not found.", 404));
      }

      if (req.user.role !== "admin" && submission.event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to grade this submission.", 403));
      }

      if (submission.status === "screening") {
        return next(
          new AppError(
            "Cannot update submission status while AI screening is actively in progress.",
            409
          )
        );
      }

      const transition = applySubmissionStatusTransition(submission, status);
      const manualDecision = ["shortlisted", "winner", "rejected"].includes(status)
        ? {
            status,
            decidedBy: req.user._id,
            decidedAt: new Date(),
          }
        : {
            status: null,
            decidedBy: null,
            decidedAt: null,
          };
      const screeningFieldsReset =
        status === "screening_pending"
          ? {
              screeningStatus: "queued",
              screeningAttempts: 0,
              screeningClaimedAt: null,
              screeningLeaseToken: null,
              screeningRetryAt: null,
              screeningLastError: null,
              screeningFailedAt: null,
              screeningDeadLetter: false,
              screeningDeadLetterAt: null,
              screeningDeadLetterReason: null,
              screeningDeadLetterMeta: null,
            }
          : {
              screeningClaimedAt: null,
              screeningLeaseToken: null,
              screeningRetryAt: null,
              ...(submission.screeningStatus === "processing"
                ? { screeningStatus: status === "screened" ? "completed" : "failed" }
                : {}),
            };

      const updatedSubmission = await Submission.findOneAndUpdate(
        { _id: submission._id, status: { $ne: "screening" } },
        {
          $set: {
            status: submission.status,
            shortlistStatus: submission.shortlistStatus,
            manualDecision,
            ...screeningFieldsReset,
          },
        },
        { new: true, runValidators: true }
      )
        .populate("event")
        .populate("participant");

      if (!updatedSubmission) {
        return next(
          new AppError(
            "Cannot update submission status while AI screening is actively in progress.",
            409
          )
        );
      }

      if (status === "screening_pending") {
        const enqueueResult = await screeningQueue.enqueue(updatedSubmission._id, {
          force: true,
          roundId: updatedSubmission.round
            ? updatedSubmission.round.toString()
            : undefined,
          evaluationCriteria: updatedSubmission.event?.evaluationCriteria,
        });
        if (isEnqueueFailure(enqueueResult)) {
          return next(enqueueFailureToAppError(enqueueResult));
        }
      }

      // Revoke shortlist socket access if participant/team lost shortlisted eligibility
      if (transition.lostShortlist) {
        try {
          const {
            revokeShortlistAccessForRecord,
            revokeShortlistAccess,
          } = require("../socket");
          if (typeof revokeShortlistAccessForRecord === "function") {
            await revokeShortlistAccessForRecord(updatedSubmission);
          } else if (typeof revokeShortlistAccess === "function") {
            const eventId = updatedSubmission.event._id || updatedSubmission.event;
            const participantId =
              updatedSubmission.participant._id || updatedSubmission.participant;
            revokeShortlistAccess(eventId, participantId);
          }
        } catch (revErr) {
          console.error(
            "Socket revocation error on submission unshortlist:",
            revErr
          );
        }
      }

      if (updatedSubmission.participant && updatedSubmission.participant.email) {
        sendMailHelper({
          to: updatedSubmission.participant.email,
          subject: `New Status Update for ${updatedSubmission.projectTitle}`,
          text: `Your submission status for ${updatedSubmission.projectTitle} has been updated to: ${status}.`
        }).catch(console.error);
      }

      res.status(200).json({
        success: true,
        message: `Submission status updated to '${status}'.`,
        submission: updatedSubmission,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   DELETE /api/submissions/:id
// @desc    Delete own submission (Participant only)
router.delete(
  "/:id",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const submission = await Submission.findById(req.params.id);
      if (!submission) {
        return next(new AppError("Submission not found.", 404));
      }

      if (submission.participant.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to delete this submission.", 403));
      }

      const wasShortlisted = isSubmissionShortlisted(submission);

      // Delete file from storage
      await storageService.delete(submission.fileUrl);

      const deletedSubmission = await Submission.findByIdAndDelete(req.params.id);
      if (deletedSubmission?.round) {
        await releaseRoundSeats(
          deletedSubmission.round,
          getSubmissionSeatCount(deletedSubmission)
        ).catch((relErr) => {
          console.error("Failed to release round seats after submission delete:", relErr?.message || relErr);
        });
      }

      if (wasShortlisted) {
        try {
          const { revokeShortlistAccessForRecord } = require("../socket");
          if (typeof revokeShortlistAccessForRecord === "function") {
            await revokeShortlistAccessForRecord(submission);
          }
        } catch (revErr) {
          console.error("Socket revocation error on submission delete:", revErr);
        }
      }

      res.status(200).json({
        success: true,
        message: "Submission and associated file deleted successfully.",
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/submissions/event/:eventId/export/csv
// @desc    Export event submissions to CSV (Organizer only)
router.get(
  "/event/:eventId/export/csv",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event || (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString())) {
        return next(new AppError("Not authorized to export data.", 403));
      }

      const submissions = await Submission.find({ event: req.params.eventId })
        .populate("participant", "name email")
        .populate("track", "name");

      let csvContent = "Project Title,Team Name,Lead Name,Lead Email,Track,Overall Score,Domain,Shortlist Status,Date Submitted\n";
      
      submissions.forEach(sub => {
        const title = `"${(sub.projectTitle || "").replace(/"/g, '""')}"`;
        const team = `"${(sub.teamName || "").replace(/"/g, '""')}"`;
        const leadName = `"${(sub.participant?.name || "").replace(/"/g, '""')}"`;
        const leadEmail = `"${(sub.participant?.email || "").replace(/"/g, '""')}"`;
        const track = `"${(sub.track?.name || "General").replace(/"/g, '""')}"`;
        const score = sub.aiScore !== null ? sub.aiScore : "N/A";
        const domain = `"${(sub.aiAnalysis?.domain || "N/A").replace(/"/g, '""')}"`;
        const shortlist = sub.shortlistStatus;
        const date = sub.submittedAt.toISOString();

        csvContent += `${title},${team},${leadName},${leadEmail},${track},${score},${domain},${shortlist},${date}\n`;
      });

      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename=submissions-${req.params.eventId}.csv`);
      res.status(200).send(csvContent);
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/submissions/event/:eventId/export/xlsx
// @desc    Export event submissions to Excel (Organizer only)
router.get(
  "/event/:eventId/export/xlsx",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event || (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString())) {
        return next(new AppError("Not authorized to export data.", 403));
      }

      if (!ExcelJS) {
        ExcelJS = require("exceljs");
      }

      const submissions = await Submission.find({ event: req.params.eventId })
        .populate("participant", "name email")
        .populate("track", "name");

      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("Submissions Report");

      sheet.columns = [
        { header: "Project Title", key: "title", width: 30 },
        { header: "Team Name", key: "teamName", width: 20 },
        { header: "Lead Name", key: "leadName", width: 20 },
        { header: "Lead Email", key: "leadEmail", width: 25 },
        { header: "Track", key: "track", width: 15 },
        { header: "Overall AI Score", key: "aiScore", width: 15 },
        { header: "Technical Score (1-10)", key: "tech", width: 20 },
        { header: "Design Score (1-10)", key: "design", width: 20 },
        { header: "Viability Score (1-10)", key: "viability", width: 20 },
        { header: "AI Domain Classification", key: "domain", width: 20 },
        { header: "Shortlist Status", key: "shortlistStatus", width: 15 },
        { header: "Submission Date", key: "submittedAt", width: 25 }
      ];

      submissions.forEach(sub => {
        sheet.addRow({
          title: sub.projectTitle,
          teamName: sub.teamName || "Solo",
          leadName: sub.participant?.name || "N/A",
          leadEmail: sub.participant?.email || "N/A",
          track: sub.track?.name || "General",
          aiScore: sub.aiScore !== null ? sub.aiScore : "N/A",
          tech: sub.aiAnalysis?.technicalScore || "N/A",
          design: sub.aiAnalysis?.designScore || "N/A",
          viability: sub.aiAnalysis?.viabilityScore || "N/A",
          domain: sub.aiAnalysis?.domain || "N/A",
          shortlistStatus: sub.shortlistStatus,
          submittedAt: sub.submittedAt.toISOString()
        });
      });

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename=submissions-${req.params.eventId}.xlsx`);
      
      await workbook.xlsx.write(res);
      res.end();
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/submissions/event/:eventId/export/pdf
// @desc    Export shortlisted submissions report as PDF (Organizer only)
router.get(
  "/event/:eventId/export/pdf",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event || (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString())) {
        return next(new AppError("Not authorized to export data.", 403));
      }

      if (!PDFDocument) {
        PDFDocument = require("pdfkit");
      }

      const submissions = await Submission.find({ event: req.params.eventId, shortlistStatus: "shortlisted" })
        .populate("participant", "name email")
        .populate("track", "name");

      const doc = new PDFDocument({ margin: 50 });
      
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename=shortlist-${req.params.eventId}.pdf`);
      
      doc.pipe(res);

      // Title Page / Header
      doc.fillColor("#1e1b4b").fontSize(24).text("EventBuddy OS - Hackathon Finalists", { align: "center" });
      doc.fontSize(10).fillColor("#64748b").text(`Event: ${event.title}`, { align: "center" });
      doc.text(`Generated on: ${new Date().toLocaleDateString()}`, { align: "center" });
      doc.moveDown(2);

      doc.fillColor("#0f172a").fontSize(14).text(`Shortlisted Finalists (${submissions.length} total)`, { underline: true });
      doc.moveDown();

      if (submissions.length === 0) {
        doc.fontSize(12).fillColor("#ef4444").text("No submissions have been added to the shortlist yet.");
      } else {
        submissions.forEach((sub, index) => {
          doc.fontSize(12).fillColor("#8b5cf6").text(`${index + 1}. ${sub.projectTitle}`);
          doc.fontSize(10).fillColor("#0f172a").text(`   Team: ${sub.teamName || "Solo"} | Track: ${sub.track?.name || "General"}`);
          doc.text(`   Lead Participant: ${sub.participant?.name || "N/A"} (${sub.participant?.email || "N/A"})`);
          doc.text(`   AI Assessment Score: ${sub.aiScore !== null ? sub.aiScore : "N/A"}/100`);
          if (sub.aiAnalysis?.domain) {
            doc.text(`   Domain: ${sub.aiAnalysis.domain}`);
          }
          if (sub.aiAnalysis?.summary) {
            doc.fillColor("#475569").text(`   Summary: "${sub.aiAnalysis.summary}"`);
          }
          doc.moveDown();
        });
      }

      doc.end();
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/submissions/event/:eventId/analytics
// @desc    Get aggregated analytics data for an event's submissions
router.get("/event/:eventId/analytics", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.eventId);
    if (!event) return next(new AppError("Event not found.", 404));
    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized.", 403));
    }
    
    const all = await Submission.find({ event: req.params.eventId });
    
    // Daily submission trend (last 14 days)
    const now = new Date();
    const dailyMap = {};
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now); d.setDate(d.getDate() - i);
      const key = d.toISOString().split('T')[0];
      dailyMap[key] = 0;
    }
    all.forEach(s => {
      const key = new Date(s.createdAt).toISOString().split('T')[0];
      if (dailyMap[key] !== undefined) dailyMap[key]++;
    });
    const dailyTrend = Object.entries(dailyMap).map(([date, count]) => ({ date, count }));
    
    // Status breakdown
    const statusBreakdown = {};
    all.forEach(s => { statusBreakdown[s.status] = (statusBreakdown[s.status] || 0) + 1; });
    
    // Score distribution buckets
    const scored = all.filter(s => s.aiScore !== null);
    const scoreBuckets = { '0-20': 0, '21-40': 0, '41-60': 0, '61-80': 0, '81-100': 0 };
    scored.forEach(s => {
      if (s.aiScore <= 20) scoreBuckets['0-20']++;
      else if (s.aiScore <= 40) scoreBuckets['21-40']++;
      else if (s.aiScore <= 60) scoreBuckets['41-60']++;
      else if (s.aiScore <= 80) scoreBuckets['61-80']++;
      else scoreBuckets['81-100']++;
    });
    
    res.status(200).json({
      success: true,
      analytics: {
        total: all.length,
        screened: all.filter(s => s.aiScore !== null).length,
        shortlisted: all.filter(s => s.shortlistStatus === 'shortlisted').length,
        avgScore: scored.length ? Math.round(scored.reduce((s, sub) => s + sub.aiScore, 0) / scored.length) : 0,
        dailyTrend,
        statusBreakdown,
        scoreBuckets
      }
    });
  } catch (err) { next(err); }
});

// @route   GET /api/submissions/event/:eventId/screening-dlq
// @desc    List dead-lettered AI screening submissions for an event
router.get(
  "/event/:eventId/screening-dlq",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      if (!isObjectIdOrHexString(req.params.eventId)) {
        return next(new AppError("Event not found.", 404));
      }

      const event = await Event.findById(req.params.eventId);
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      if (
        req.user.role !== "admin" &&
        event.organizer.toString() !== req.user._id.toString()
      ) {
        return next(
          new AppError("Not authorized to view the screening DLQ for this event.", 403)
        );
      }

      const deadLettered = await Submission.find({
        event: event._id,
        screeningDeadLetter: true,
      }).select(
        "_id projectTitle status screeningStatus screeningAttempts screeningLastError screeningFailedAt screeningDeadLetter screeningDeadLetterAt screeningDeadLetterReason screeningDeadLetterMeta screeningIdempotencyKey screeningRubricVersion round"
      );

      res.status(200).json({
        success: true,
        count: deadLettered.length,
        submissions: deadLettered,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/submissions/:id/screening-dlq/replay
// @desc    Reset a dead-lettered submission and re-enqueue it for AI screening
router.post(
  "/:id/screening-dlq/replay",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      if (!isObjectIdOrHexString(req.params.id)) {
        return next(new AppError("Submission not found.", 404));
      }

      const submission = await Submission.findById(req.params.id).populate("event");
      if (!submission) {
        return next(new AppError("Submission not found.", 404));
      }

      if (
        req.user.role !== "admin" &&
        submission.event?.organizer?.toString() !== req.user._id.toString()
      ) {
        return next(
          new AppError("Not authorized to replay screening for this submission.", 403)
        );
      }

      if (submission.status === "screening") {
        return next(
          new AppError(
            "Cannot replay screening while AI screening is actively in progress.",
            409
          )
        );
      }

      if (!submission.screeningDeadLetter) {
        return next(
          new AppError("Submission is not in the screening dead-letter queue.", 404)
        );
      }

      const replayed = await Submission.findOneAndUpdate(
        {
          _id: submission._id,
          status: { $ne: "screening" },
          screeningDeadLetter: true,
        },
        {
          $set: {
            status: "screening_pending",
            shortlistStatus: "pending",
            screeningStatus: "queued",
            screeningAttempts: 0,
            screeningClaimedAt: null,
            screeningLeaseToken: null,
            screeningRetryAt: null,
            screeningLastError: null,
            screeningFailedAt: null,
            screeningDeadLetter: false,
            screeningDeadLetterAt: null,
            screeningDeadLetterReason: null,
            screeningDeadLetterMeta: null,
          },
        },
        { new: true }
      );

      if (!replayed) {
        return next(
          new AppError(
            "Submission screening state changed and can no longer be replayed.",
            409
          )
        );
      }

      const enqueueResult = await screeningQueue.enqueue(replayed._id, {
        force: true,
        roundId: replayed.round
          ? replayed.round.toString()
          : submission.round
            ? submission.round.toString()
            : undefined,
        evaluationCriteria: submission.event?.evaluationCriteria,
      });
      if (isEnqueueFailure(enqueueResult)) {
        return next(enqueueFailureToAppError(enqueueResult));
      }

      res.status(200).json({
        success: true,
        message: "Dead-lettered submission re-queued for AI screening.",
        submission: replayed,
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
module.exports.isSubmissionShortlisted = isSubmissionShortlisted;
module.exports.applySubmissionStatusTransition = applySubmissionStatusTransition;
