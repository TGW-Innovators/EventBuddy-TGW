const express = require("express");
const router = express.Router();
const Announcement = require("../models/Announcement");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const { protect, authorize, optionalAuth } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const {
  queueAnnouncementEmailDelivery,
  resolveAnnouncementEmailConcurrency,
} = require("../utils/announcementEmailSender");
const {
  ANNOUNCEMENT_SORT,
  announcementsAfterCursor,
  buildAnnouncementPage,
  parseAnnouncementPageQuery,
} = require("../utils/announcementPagination");

/**
 * Determines which announcement audiences a user is authorized to see for an event:
 * - "all": Public announcements (visible to all guests and participants)
 * - "registered": Announcements for confirmed attendees
 * - "shortlisted": Announcements for participants whose project has been shortlisted
 * - Organizers, administrators, and assigned judges have access to all visibility tiers.
 */
const getAnnouncementAudiencesForUser = async (event, user) => {
  if (!event) return [];

  const authUser = user && user.isVerified !== false ? user : null;

  if (authUser) {
    // Administrator override
    if (authUser.role === "admin") {
      return ["all", "registered", "shortlisted"];
    }

    // Event organizer
    if (
      event.organizer &&
      event.organizer.toString() === authUser._id.toString()
    ) {
      return ["all", "registered", "shortlisted"];
    }

    // Assigned judge panel
    if (
      event.judges &&
      event.judges.some(
        (j) =>
          (j.user && j.user.toString() === authUser._id.toString()) ||
          (authUser.email &&
            j.email &&
            j.email.toLowerCase() === authUser.email.toLowerCase())
      )
    ) {
      return ["all", "registered", "shortlisted"];
    }

    // Check if user is a confirmed registered participant
    const registration = await Registration.findOne({
      event: event._id,
      $or: [
        { participant: authUser._id },
        { teamMembers: { $elemMatch: { user: authUser._id, status: "accepted" } } },
        ...(authUser.email
          ? [{ teamMembers: { $elemMatch: { user: null, email: authUser.email.toLowerCase(), status: "accepted" } } }]
          : []),
      ],
      status: "registered",
    });

    if (registration) {
      // Check if participant or their team is shortlisted
      const shortlisted = await Submission.findOne({
        event: event._id,
        $and: [
          {
            $or: [
              { participant: authUser._id },
              ...(authUser.email
                ? [{ "teamMembers.email": authUser.email.toLowerCase() }]
                : []),
            ],
          },
          {
            $or: [
              { shortlistStatus: "shortlisted" },
              { status: { $in: ["shortlisted", "winner"] } },
            ],
          },
        ],
      });

      if (shortlisted) {
        return ["all", "registered", "shortlisted"];
      }
      return ["all", "registered"];
    }
  }

  // Public guests and unregistered viewers only receive announcements visible to "all"
  return ["all"];
};

/**
 * Resolves the recipient list for announcement email dispatches based on audience:
 * - "shortlisted": Only confirmed participants whose submissions or teams are shortlisted.
 * - "registered" | "all": Confirmed registered participants and accepted team members.
 * Non-shortlisted participants NEVER receive shortlisted announcements.
 * Deduplicates recipient email addresses and avoids exposing recipient PII in responses/logs.
 */
const getAnnouncementEmailRecipients = async (
  eventId,
  visibleTo = "registered"
) => {
  if (!eventId) return [];

  const recipientMap = new Map();

  const addRecipient = (name, email) => {
    if (!email || typeof email !== "string") return;
    const cleanEmail = email.toLowerCase().trim();
    if (cleanEmail && !recipientMap.has(cleanEmail)) {
      recipientMap.set(cleanEmail, {
        name:
          (name && typeof name === "string" ? name.trim() : "") ||
          "Participant",
        email: cleanEmail,
      });
    }
  };

  if (visibleTo === "shortlisted") {
    // Only participants and team members with a shortlisted submission
    const shortlistedSubmissions = await Submission.find({
      event: eventId,
      $or: [
        { shortlistStatus: "shortlisted" },
        { status: { $in: ["shortlisted", "winner"] } },
      ],
    }).populate("participant", "name email");

    for (const sub of shortlistedSubmissions) {
      if (sub.participant && sub.participant.email) {
        addRecipient(sub.participant.name, sub.participant.email);
      }
      if (Array.isArray(sub.teamMembers)) {
        for (const tm of sub.teamMembers) {
          if (tm && tm.email) {
            addRecipient(tm.name, tm.email);
          }
        }
      }
    }
  } else {
    // "registered" or "all": confirmed registered attendees and accepted team members
    const registrations = await Registration.find({
      event: eventId,
      status: "registered",
    }).populate("participant", "name email");

    for (const reg of registrations) {
      if (reg.participant && reg.participant.email) {
        addRecipient(reg.participant.name, reg.participant.email);
      }
      if (Array.isArray(reg.teamMembers)) {
        for (const tm of reg.teamMembers) {
          if (tm && tm.email && (!tm.status || tm.status === "accepted")) {
            addRecipient(tm.name, tm.email);
          }
        }
      }
    }
  }

  return Array.from(recipientMap.values());
};

const getAnnouncementRoom = (eventId, visibleTo) =>
  visibleTo === "registered"
    ? `event_${eventId}_registered`
    : visibleTo === "shortlisted"
    ? `event_${eventId}_shortlisted`
    : `event_${eventId}_public`;

// @route   GET /api/announcements/event/:eventId
// @desc    Get one page of announcements for an event, pinned first then newest first,
//          strictly filtered by user's audience qualification
// @query   limit (default 20, max 50), cursor (pagination.nextCursor of the previous page)
router.get("/event/:eventId", optionalAuth, async (req, res, next) => {
  try {
    const { eventId } = req.params;
    const page = parseAnnouncementPageQuery(req.query);
    if (page.error) return next(new AppError(page.error, 400));

    const event = await Event.findById(eventId).select(
      "_id organizer visibility status judges"
    );

    if (!event) return next(new AppError("Event not found.", 404));

    // Status: Draft events can only be accessed by organizers and administrators
    if (event.status === "draft") {
      if (
        !req.user ||
        (req.user.role !== "admin" &&
          event.organizer.toString() !== req.user._id.toString())
      ) {
        return next(
          new AppError("Forbidden: Draft events are not accessible.", 403)
        );
      }
    }

    // Status: Cancelled events are blocked for public guests and unregistered viewers
    if (event.status === "cancelled") {
      if (!req.user) {
        return next(
          new AppError(
            "Forbidden: Cancelled events are not accessible to public guests.",
            403
          )
        );
      }

      const audiences = await getAnnouncementAudiencesForUser(event, req.user);
      // Unregistered users only get ["all"]; require confirmed registration, judge, organizer, or admin
      if (audiences.length === 1 && audiences[0] === "all") {
        return next(
          new AppError(
            "Forbidden: Cancelled events are only accessible to organizers and confirmed attendees.",
            403
          )
        );
      }
    }

    // Visibility: Private events require authentication and attendee authorization
    if (event.visibility === "private") {
      if (!req.user) {
        return next(
          new AppError(
            "Unauthorized: Authentication required to view private event announcements.",
            401
          )
        );
      }

      const audiences = await getAnnouncementAudiencesForUser(event, req.user);
      if (audiences.length === 1 && audiences[0] === "all") {
        return next(
          new AppError(
            "Forbidden: You must be a registered participant or organizer to view announcements for this private event.",
            403
          )
        );
      }
    }

    const allowedAudiences = await getAnnouncementAudiencesForUser(
      event,
      req.user
    );

    const rows = await Announcement.find({
      event: eventId,
      visibleTo: { $in: allowedAudiences },
      ...announcementsAfterCursor(page.cursor),
    })
      .populate("author", "name avatar role")
      .sort(ANNOUNCEMENT_SORT)
      .limit(page.limit + 1);

    res
      .status(200)
      .json({ success: true, ...buildAnnouncementPage(rows, page.limit) });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/announcements/event/:eventId
// @desc    Create an announcement for an event (Organizer or admin only)
router.post(
  "/event/:eventId",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event) return next(new AppError("Event not found.", 404));

      // Resource-level ownership check
      if (
        req.user.role !== "admin" &&
        (!event.organizer ||
          event.organizer.toString() !== req.user._id.toString())
      ) {
        return next(
          new AppError(
            "Forbidden: You are not authorized to post announcements for this event.",
            403
          )
        );
      }

      if (event.status === "cancelled") {
        return next(
          new AppError("Cannot post announcements to a cancelled event.", 400)
        );
      }

      const { title, body, priority, isPinned, visibleTo, sendEmail } =
        req.body;
      if (!title?.trim())
        return next(new AppError("Announcement title is required.", 400));
      if (!body?.trim())
        return next(new AppError("Announcement body is required.", 400));

      const validVisibilities = ["all", "registered", "shortlisted"];
      if (visibleTo !== undefined && !validVisibilities.includes(visibleTo)) {
        return next(
          new AppError(
            "Invalid audience: visibleTo must be 'all', 'registered', or 'shortlisted'.",
            400
          )
        );
      }
      const targetVisibility = visibleTo || "registered";

      const announcement = await Announcement.create({
        event: req.params.eventId,
        author: req.user._id,
        title: title.trim(),
        body: body.trim(),
        priority: priority || "normal",
        isPinned: !!isPinned,
        visibleTo: targetVisibility,
      });

      // Optionally queue email delivery to audience-qualified recipients.
      // Provider sends run in the background with bounded concurrency.
      let emailDelivery = null;
      if (sendEmail) {
        try {
          const recipients = await getAnnouncementEmailRecipients(
            req.params.eventId,
            targetVisibility
          );

          emailDelivery = await queueAnnouncementEmailDelivery({
            announcement,
            event,
            recipients,
            title: title.trim(),
            body: body.trim(),
          });
        } catch (emailErr) {
          console.error(
            "[Announcements] Email broadcast error:",
            emailErr.message || emailErr
          );
        }
      }

      await announcement.populate("author", "name avatar role");

      // Emit via socket with audience separation
      try {
        const { getIO } = require("../socket");
        const io = getIO();
        if (io) {
          const targetRoom =
            announcement.visibleTo === "registered"
              ? `event_${req.params.eventId}_registered`
              : announcement.visibleTo === "shortlisted"
              ? `event_${req.params.eventId}_shortlisted`
              : `event_${req.params.eventId}_public`;

          io.to(targetRoom).emit("announcement_live", announcement);
        }
      } catch (sErr) {
        console.error("Socket emit announcement error:", sErr);
      }

      const response = { success: true, announcement };
      if (sendEmail) {
        response.emailDelivery = emailDelivery
          ? {
              status: emailDelivery.status,
              totalRecipients: emailDelivery.totalRecipients,
              queuedCount: emailDelivery.queuedCount,
              concurrencyLimit: emailDelivery.concurrencyLimit,
            }
          : {
              status: "failed",
              totalRecipients: 0,
              queuedCount: 0,
              concurrencyLimit: resolveAnnouncementEmailConcurrency(),
            };
      }

      res.status(201).json(response);
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/announcements/live-push
// @desc    Quick push announcement to live event banner (Resource-level organizer check enforced)
router.post(
  "/live-push",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const { eventId, title, body, priority, visibleTo } = req.body;
      if (typeof eventId !== "string" || !eventId.trim()) {
        return next(new AppError("Event ID is required.", 400));
      }
      if (!title?.trim())
        return next(new AppError("Title is required.", 400));

      const normalizedEventId = String(eventId.trim());
      const event = await Event.findById(normalizedEventId);
      if (!event) return next(new AppError("Event not found.", 404));

      // Resource-level organizer ownership check
      if (
        req.user.role !== "admin" &&
        (!event.organizer ||
          event.organizer.toString() !== req.user._id.toString())
      ) {
        return next(
          new AppError(
            "Forbidden: You are not authorized to broadcast live announcements for this event.",
            403
          )
        );
      }

      if (event.status === "cancelled") {
        return next(
          new AppError(
            "Cannot broadcast live announcements for a cancelled event.",
            400
          )
        );
      }

      const validVisibilities = ["all", "registered", "shortlisted"];
      if (visibleTo !== undefined && !validVisibilities.includes(visibleTo)) {
        return next(
          new AppError(
            "Invalid audience: visibleTo must be 'all', 'registered', or 'shortlisted'.",
            400
          )
        );
      }
      const targetVisibility = visibleTo || "all";

      const announcement = await Announcement.create({
        event: normalizedEventId,
        author: req.user._id,
        title: title.trim(),
        body: (body || title).trim(),
        priority: priority || "urgent",
        isPinned: true,
        visibleTo: targetVisibility,
      });

      await announcement.populate("author", "name avatar role");

      // Emit with strict audience separation
      try {
        const { getIO } = require("../socket");
        const io = getIO();
        if (io) {
          const targetRoom =
            announcement.visibleTo === "registered"
              ? `event_${normalizedEventId}_registered`
              : announcement.visibleTo === "shortlisted"
              ? `event_${normalizedEventId}_shortlisted`
              : `event_${normalizedEventId}_public`;

          io.to(targetRoom).emit("announcement_live", announcement);
        }
      } catch (sErr) {
        console.error("Socket push error:", sErr);
      }

      res.status(201).json({ success: true, announcement });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/announcements/:announcementId/email-delivery
// @desc    Get immediate announcement email delivery status (Organizer or admin only)
router.get(
  "/:announcementId/email-delivery",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const announcementQuery = Announcement.findById(
        req.params.announcementId
      );
      const announcement =
        announcementQuery && typeof announcementQuery.populate === "function"
          ? await announcementQuery.populate("event", "organizer")
          : await announcementQuery;
      if (!announcement) {
        return next(new AppError("Announcement not found.", 404));
      }

      const eventOrganizerId =
        announcement.event?.organizer?._id || announcement.event?.organizer;
      if (
        req.user.role !== "admin" &&
        (!eventOrganizerId ||
          eventOrganizerId.toString() !== req.user._id.toString())
      ) {
        return next(
          new AppError(
            "Not authorized to view email delivery status for this announcement.",
            403
          )
        );
      }

      res.status(200).json({
        success: true,
        emailDelivery: announcement.emailDelivery,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   PUT /api/announcements/:id
// @desc    Update an announcement (Organizer/author only)
router.put(
  "/:id",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const announcement = await Announcement.findById(req.params.id);
      if (!announcement)
        return next(new AppError("Announcement not found.", 404));
      if (
        req.user.role !== "admin" &&
        announcement.author.toString() !== req.user._id.toString()
      ) {
        return next(
          new AppError("Not authorized to update this announcement.", 403)
        );
      }

      const previousVisibility = announcement.visibleTo;
      const { title, body, priority, isPinned, visibleTo } = req.body;
      if (title !== undefined) announcement.title = title.trim();
      if (body !== undefined) announcement.body = body.trim();
      if (priority !== undefined) announcement.priority = priority;
      if (isPinned !== undefined) announcement.isPinned = isPinned;
      if (visibleTo !== undefined) {
        if (!["all", "registered", "shortlisted"].includes(visibleTo)) {
          return next(
            new AppError(
              "Invalid audience: visibleTo must be 'all', 'registered', or 'shortlisted'.",
              400
            )
          );
        }
        announcement.visibleTo = visibleTo;
      }

      await announcement.save();
      await announcement.populate("author", "name avatar role");

      try {
        const { getIO } = require("../socket");
        const io = getIO();
        if (io) {
          const eventId = String(announcement.event?._id || announcement.event);
          const oldRoom = getAnnouncementRoom(eventId, previousVisibility);
          const newRoom = getAnnouncementRoom(eventId, announcement.visibleTo);

          if (oldRoom !== newRoom) {
            io.to(oldRoom).except(newRoom).emit("announcement_deleted", {
              _id: String(announcement._id),
              event: eventId,
            });
          }
          io.to(newRoom).emit("announcement_updated", announcement);
        }
      } catch (sErr) {
        console.error("Socket update announcement error:", sErr);
      }

      res.status(200).json({ success: true, announcement });
    } catch (err) {
      next(err);
    }
  }
);

// @route   DELETE /api/announcements/:id
// @desc    Delete an announcement (Organizer/author only)
router.delete(
  "/:id",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const announcement = await Announcement.findById(req.params.id);
      if (!announcement)
        return next(new AppError("Announcement not found.", 404));
      if (
        req.user.role !== "admin" &&
        announcement.author.toString() !== req.user._id.toString()
      ) {
        return next(
          new AppError("Not authorized to delete this announcement.", 403)
        );
      }

      const eventId = String(announcement.event?._id || announcement.event);
      const announcementId = String(announcement._id);
      const targetRoom = getAnnouncementRoom(eventId, announcement.visibleTo);

      await announcement.deleteOne();

      try {
        const { getIO } = require("../socket");
        const io = getIO();
        if (io) {
          io.to(targetRoom).emit("announcement_deleted", {
            _id: announcementId,
            event: eventId,
          });
        }
      } catch (sErr) {
        console.error("Socket delete announcement error:", sErr);
      }

      res.status(200).json({ success: true, message: "Announcement deleted." });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
module.exports.getAnnouncementAudiencesForUser = getAnnouncementAudiencesForUser;
module.exports.getAnnouncementEmailRecipients = getAnnouncementEmailRecipients;
