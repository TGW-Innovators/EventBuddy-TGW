const express = require("express");
const router = express.Router();
const ScheduledEmail = require("../models/ScheduledEmail");
const Event = require("../models/Event");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const {
  dispatchScheduledEmail,
  cancelScheduledEmail,
  editScheduledEmail,
} = require("../utils/scheduledEmailDispatcher");

const {
  validateCustomRecipients,
  MAX_CUSTOM_RECIPIENTS,
} = require("../utils/customRecipients");

// Create and edit share these rules, so an edit cannot store what create would refuse.
function readEmailFields({ subject, htmlContent, targetAudience, customRecipients, scheduledAt }) {
  if (!subject || !htmlContent || !scheduledAt) {
    throw new AppError("Subject, HTML content, and scheduled date are required.", 400);
  }

  return {
    subject,
    htmlContent,
    targetAudience: targetAudience || "all_registered",
    customRecipients: targetAudience === "custom" ? validateCustomRecipients(customRecipients) : [],
    scheduledAt: new Date(scheduledAt),
  };
}

const DEFAULT_SCHEDULED_EMAIL_PAGE_SIZE = 10;
const MAX_SCHEDULED_EMAIL_PAGE_SIZE = 50;

function parsePaginationParam(raw, name, { defaultValue, max } = {}) {
  if (raw === undefined || raw === "") return { value: defaultValue };
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    return { error: `${name} must be a positive integer.` };
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { error: `${name} must be at least 1.` };
  }
  if (max !== undefined && parsed > max) {
    return { error: `${name} must not exceed ${max}.` };
  }
  return { value: parsed };
}

// @route   POST /api/email-scheduler/event/:eventId
// @desc    Schedule a new email (Organizer only)
router.post(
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
        return next(new AppError("Not authorized to manage emails for this event.", 403));
      }

      const scheduledEmail = await ScheduledEmail.create({
        event: event._id,
        organizer: req.user._id,
        ...readEmailFields(req.body),
      });

      res.status(201).json({
        success: true,
        message: "Email scheduled successfully!",
        scheduledEmail,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/email-scheduler/event/:eventId
// @desc    List paginated scheduled emails for an event (Organizer only)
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
        return next(new AppError("Not authorized to view emails for this event.", 403));
      }

      const pageParam = parsePaginationParam(req.query.page, "Page", { defaultValue: 1 });
      if (pageParam.error) return next(new AppError(pageParam.error, 400));

      const limitParam = parsePaginationParam(req.query.limit, "Limit", {
        defaultValue: DEFAULT_SCHEDULED_EMAIL_PAGE_SIZE,
        max: MAX_SCHEDULED_EMAIL_PAGE_SIZE,
      });
      if (limitParam.error) return next(new AppError(limitParam.error, 400));

      const page = pageParam.value;
      const limit = limitParam.value;
      const skip = (page - 1) * limit;
      const filter = { event: event._id };

      const [totalCount, scheduledEmails] = await Promise.all([
        ScheduledEmail.countDocuments(filter),
        ScheduledEmail.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(limit),
      ]);

      const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / limit);
      const hasMore = page < totalPages;

      res.status(200).json({
        success: true,
        count: scheduledEmails.length,
        scheduledEmails,
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasMore,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   PUT /api/email-scheduler/:id
// @desc    Edit a scheduled email before a worker claims it (Organizer only)
router.put(
  "/:id",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const scheduledEmail = await ScheduledEmail.findById(req.params.id);
      if (!scheduledEmail) {
        return next(new AppError("Scheduled email not found.", 404));
      }

      const event = await Event.findById(scheduledEmail.event);
      if (!event || (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString())) {
        return next(new AppError("Not authorized to edit this email.", 403));
      }

      const { subject, htmlContent, targetAudience, customRecipients, scheduledAt } = req.body || {};

      // Create reads an empty audience as everyone. An edit must not widen it that way.
      if (targetAudience !== undefined && !targetAudience) {
        return next(new AppError("Target audience cannot be empty.", 400));
      }

      // Omitted fields keep their stored value, and the result is checked like a new email.
      scheduledEmail.set(readEmailFields({ ...scheduledEmail.toObject(), ...req.body }));
      await scheduledEmail.validate();

      if (scheduledAt !== undefined && scheduledEmail.scheduledAt <= new Date()) {
        return next(new AppError("Scheduled date must be in the future.", 400));
      }

      const changes = {};
      if (subject !== undefined) changes.subject = scheduledEmail.subject;
      if (htmlContent !== undefined) changes.htmlContent = scheduledEmail.htmlContent;
      if (scheduledAt !== undefined) changes.scheduledAt = scheduledEmail.scheduledAt;
      // An audience and its custom list are one choice, so they are written together.
      if (targetAudience !== undefined || customRecipients !== undefined) {
        changes.targetAudience = scheduledEmail.targetAudience;
        changes.customRecipients = scheduledEmail.customRecipients;
      }
      if (Object.keys(changes).length === 0) {
        return next(new AppError("No email changes supplied.", 400));
      }

      // The checks above used a copy that may be stale by now. Only this write decides.
      const edit = await editScheduledEmail(scheduledEmail, changes);
      if (!edit.edited) {
        if (edit.status === "not_found") {
          return next(new AppError("Scheduled email not found.", 404));
        }
        // A record that still reads "scheduled" is held by a processing lease.
        if (edit.status === "sending" || edit.status === "scheduled") {
          return next(new AppError("This email is already being processed and can no longer be edited.", 409));
        }
        return next(new AppError("Cannot edit an email with status '" + edit.status + "'.", 409));
      }

      res.status(200).json({
        success: true,
        message: "Scheduled email updated successfully.",
        scheduledEmail: edit.scheduledEmail,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   PUT /api/email-scheduler/:id/cancel
// @desc    Cancel a scheduled email (Organizer only)
router.put(
  "/:id/cancel",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const scheduledEmail = await ScheduledEmail.findById(req.params.id);
      if (!scheduledEmail) {
        return next(new AppError("Scheduled email not found.", 404));
      }

      const event = await Event.findById(scheduledEmail.event);
      if (!event || (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString())) {
        return next(new AppError("Not authorized to cancel this email.", 403));
      }

      // Cancellation and dispatch compete through the same atomic status transition.
      const cancellation = await cancelScheduledEmail(req.params.id);
      if (!cancellation.cancelled) {
        return next(
          new AppError(
            "Cannot cancel an email with status '" + cancellation.status + "'.",
            400
          )
        );
      }
      const cancelledEmail = cancellation.scheduledEmail;

      res.status(200).json({
        success: true,
        message: "Scheduled email cancelled successfully.",
        scheduledEmail: cancelledEmail,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/email-scheduler/:id/send-now
// @desc    Send a scheduled email immediately (Organizer only)
router.post(
  "/:id/send-now",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const scheduledEmail = await ScheduledEmail.findById(req.params.id);
      if (!scheduledEmail) {
        return next(new AppError("Scheduled email not found.", 404));
      }

      const event = await Event.findById(scheduledEmail.event);
      if (!event || (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString())) {
        return next(new AppError("Not authorized to send this email.", 403));
      }

      const result = await dispatchScheduledEmail(scheduledEmail._id, { source: "manual" });

      if (!result.claimed) {
        if (result.status === "sent") {
          return next(new AppError("This email has already been sent.", 400));
        }
        if (result.status === "cancelled") {
          return next(new AppError("Cannot send a cancelled email.", 400));
        }
        if (result.status === "no_recipients") {
          return next(
            new AppError(
              "No recipients were found for the selected audience, so nothing was sent.",
              400
            )
          );
        }
        if (result.status === "sending") {
          return next(new AppError("This email is already being processed.", 409));
        }
        if (result.status === "not_found") {
          return next(new AppError("Scheduled email not found.", 404));
        }
        return next(new AppError("This email cannot be dispatched from its current state.", 409));
      }

      const processedEmail = result.scheduledEmail;
      const message = result.noRecipients
        ? "No recipients were found for the selected audience, so nothing was sent."
        : "Email processing " + (result.completed ? "finished. " : "is continuing. ") +
          (processedEmail ? processedEmail.sentCount : 0) + " delivered, " +
          (processedEmail ? processedEmail.failedCount : 0) + " failed.";

      res.status(result.completed ? 200 : 202).json({
        success: true,
        message,
        scheduledEmail: processedEmail,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Retain the router helper for any existing internal integrations.
router.executeEmailSend = (scheduledEmail) =>
  dispatchScheduledEmail(scheduledEmail._id, { source: "manual" });

module.exports = router;
module.exports.DEFAULT_SCHEDULED_EMAIL_PAGE_SIZE = DEFAULT_SCHEDULED_EMAIL_PAGE_SIZE;
module.exports.MAX_SCHEDULED_EMAIL_PAGE_SIZE = MAX_SCHEDULED_EMAIL_PAGE_SIZE;
module.exports.MAX_CUSTOM_RECIPIENTS = MAX_CUSTOM_RECIPIENTS;
module.exports.readEmailFields = readEmailFields;
