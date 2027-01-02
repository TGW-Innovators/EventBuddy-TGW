const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const User = require("../models/User");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { parsePaginationParam } = require("../utils/pagination");
const {
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  parsePaginationQuery,
} = require("../utils/pagination");
const emailService = require("../utils/emailService");
const rateLimit = require("express-rate-limit");
const {
  normalizeEmail,
  isObjectIdLike,
  findAttendee,
  getCheckIn,
  isCheckInAuthorized,
  isEventOwnerOrAdmin,
  buildCheckInUpdate,
  buildUndoUpdate,
  buildRosterPipeline,
  buildRosterExportPipeline,
  formatRosterPage,
  ROSTER_CSV_HEADER,
  rosterRowToCsvLine,
  ROSTER_STATUSES,
} = require("../utils/checkIn");
const { withdrawIneligibleSeekers } = require("../utils/matchingEligibility");
const {
  getRegistrationSeatCount,
  confirmPromotion,
  reserveSeatsInSession,
  releaseSeatsInSession,
  promoteWaitlistedInSession,
  runInEventTransaction,
} = require("../utils/waitlistService");

// Check in Route Rate Limiter (event day roster reads, writes and export in
// production). The ceiling stays generous because a whole venue can share
// one public IP while volunteers check attendees in.
const checkInLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 600, // 600 check in requests per IP per window in production
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    if (process.env.NODE_ENV !== "production") return true;
    const ip = req.ip || req.connection?.remoteAddress || "";
    return ip === "127.0.0.1" || ip === "::1" || ip.includes("127.0.0.1");
  },
  message: {
    success: false,
    message: "Too many check in requests. Please try again after 15 minutes.",
  },
});


/**
 * Returns why an event cannot take registrations right now, or null when it is open.
 * Shared by new registrations and team invitation acceptance so both apply the same
 * lifecycle and registration-window rules.
 */
function getRegistrationClosedReason(event, now = new Date()) {
  if (!event) return "This event no longer exists.";
  if (event.status === "cancelled") return "This event has been cancelled.";
  if (event.status !== "published") return "This event workspace is not accepting registrations.";
  if (event.registrationStart && new Date(event.registrationStart) > now) {
    return "Registration period has not opened yet.";
  }
  if (event.registrationEnd && new Date(event.registrationEnd) < now) {
    return "Registration period has concluded.";
  }
  return null;
}

async function notifyRegistrationStatus(registration, eventTitle, promoted = false) {
  const teamRecipients =
    registration.registrationType === "team" && Array.isArray(registration.teamMembers)
      ? registration.teamMembers
      : null;

  let recipients = teamRecipients;
  if (!recipients) {
    const participant = await User.findById(registration.participant).select("name email");
    recipients = participant ? [{ name: participant.name, email: participant.email }] : [];
  }

  const uniqueRecipients = new Map();
  for (const recipient of recipients) {
    const email = String(recipient.email || "").trim().toLowerCase();
    if (email && !uniqueRecipients.has(email)) {
      uniqueRecipients.set(email, {
        email,
        name: recipient.name || "Participant",
      });
    }
  }

  for (const recipient of uniqueRecipients.values()) {
    try {
      if (promoted) {
        await emailService.sendWaitlistPromotionEmail(
          recipient.email,
          recipient.name,
          eventTitle,
          registration.teamName || ""
        );
      } else {
        await emailService.sendWaitlistJoinedEmail(
          recipient.email,
          recipient.name,
          eventTitle,
          registration.teamName || ""
        );
      }
    } catch (mailErr) {
      console.error("Failed to send waitlist status email:", mailErr?.message || mailErr);
    }
  }
}

// @route   POST /api/registrations/event/:eventId
// @desc    Register for an event (Solo or Team format)
router.post(
  "/event/:eventId",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(new mongoose.Types.ObjectId(req.params.eventId));
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      const closedReason = getRegistrationClosedReason(event);
      if (closedReason) {
        return next(new AppError(closedReason, 400));
      }

      // Capacity is reserved atomically below; full events accept waitlist entries.

      // Check existing registration
      const existing = await Registration.findOne({
        event: event._id,
        participant: req.user.id,
      });

      if (existing && existing.status !== "cancelled") {
        return next(new AppError("You are already registered (or have a pending registration) for this event.", 400));
      }

      const activeTeamMembership = await Registration.findOne({
        event: event._id,
        "teamMembers.email": String(req.user.email || "").toLowerCase(),
        status: { $in: ["pending", "registered", "waitlisted", "offered"] },
      });
      if (
        activeTeamMembership &&
        String(activeTeamMembership.participant) !== String(req.user.id)
      ) {
        return next(new AppError("You already have an active team invitation or registration for this event.", 400));
      }

      const { registrationType, teamName, teamMembers } = req.body;

      // Validate Registration Formats
      if (registrationType === "solo") {
        if (!event.allowSolo) {
          return next(new AppError("This event does not permit Solo registrations.", 400));
        }

        const outcome = await runInEventTransaction(async (session) => {
          const currentExisting = await Registration.findOne({
            event: event._id,
            participant: req.user.id,
          }).session(session);

          if (currentExisting && currentExisting.status !== "cancelled") {
            throw new AppError(
              "You are already registered (or have a pending registration) for this event.",
              400
            );
          }

          const currentTeamMembership = await Registration.findOne({
            event: event._id,
            "teamMembers.email": String(req.user.email || "").toLowerCase(),
            participant: { $ne: req.user.id },
            status: { $in: ["pending", "registered", "waitlisted", "offered"] },
          }).session(session);

          if (currentTeamMembership) {
            throw new AppError(
              "You already have an active team invitation or registration for this event.",
              400
            );
          }

          const now = new Date();
          const queuedAhead = await Registration.exists({
            event: event._id,
            status: "waitlisted",
          }).session(session);

          let status;
          let promoted = [];
          if (queuedAhead) {
            // A new entry cannot bypass people already waiting, even if a seat
            // has become free before the promotion worker ran.
            status = "waitlisted";
          } else {
            const reservedEvent = await reserveSeatsInSession(event._id, 1, session);
            status = reservedEvent ? "registered" : "waitlisted";
          }

          let registration;
          if (currentExisting) {
            currentExisting.status = status;
            currentExisting.registrationType = "solo";
            currentExisting.teamName = "";
            currentExisting.teamMembers = [];
            currentExisting.registeredAt = now;
            currentExisting.waitlistedAt = status === "waitlisted" ? now : null;
            registration = await currentExisting.save({ session });
          } else {
            const created = await Registration.create(
              [{
                event: event._id,
                participant: req.user.id,
                registrationType: "solo",
                status,
                registeredAt: now,
                waitlistedAt: status === "waitlisted" ? now : null,
              }],
              { session }
            );
            registration = created[0];
          }

          if (queuedAhead) {
            promoted = await promoteWaitlistedInSession(event._id, session);
            registration = await Registration.findById(registration._id).session(session);
          }

          return { registration, status: registration.status, promoted };
        });

        if (outcome.status === "waitlisted") {
          await notifyRegistrationStatus(outcome.registration, event.title);
          return res.status(201).json({
            success: true,
            status: "waitlisted",
            message: "This event is full or earlier waitlist entries have priority. You have been added to the waitlist and will be notified if a seat becomes available.",
            registration: outcome.registration,
          });
        }

        if (
          outcome.status === "registered" &&
          !outcome.promoted.some(
            (entry) => entry._id.toString() === outcome.registration._id.toString()
          )
        ) {
          try {
            await emailService.sendRegistrationConfirmationEmail(
              req.user.email,
              req.user.name,
              event.title
            );
          } catch (mailErr) {
            console.error("Failed to send confirmation email:", mailErr);
          }
        }

        return res.status(201).json({
          success: true,
          status: "registered",
          message: outcome.promoted.some(
            (entry) => entry._id.toString() === outcome.registration._id.toString()
          )
            ? "A seat became available and your waitlist entry has been promoted. Your registration is confirmed."
            : "Registered successfully as a Solo competitor!",
          registration: outcome.registration,
        });
      }

      if (registrationType === "team") {
        if (!event.allowTeam) {
          return next(new AppError("This event does not permit Team registrations.", 400));
        }

        if (typeof teamName !== "string" || !teamName.trim()) {
          return next(new AppError("Team name is required for team registration.", 400));
        }

        if (!teamMembers || !Array.isArray(teamMembers) || teamMembers.length === 0) {
          return next(new AppError("Please add team members for team registration.", 400));
        }

        // Team size check (Leader + Teammates)
        const totalTeamSize = teamMembers.length + 1; // Count leader
        if (totalTeamSize < event.minTeamSize || totalTeamSize > event.maxTeamSize) {
          return next(
            new AppError(
              `Invalid team size. Must be between ${event.minTeamSize} and ${event.maxTeamSize} members.`,
              400
            )
          );
        }

        // Format members schema
        // Leader is accepted automatically
        const formattedMembers = [
          {
            name: req.user.name,
            email: req.user.email,
            status: "accepted",
            user: req.user.id
          }
        ];

        // Add other pending teammates and prevent duplicate active event memberships.
        const invitedEmails = new Set([req.user.email.toLowerCase()]);
        for (const member of teamMembers) {
          if (
            !member ||
            typeof member.name !== "string" ||
            !member.name.trim() ||
            typeof member.email !== "string" ||
            !member.email.trim()
          ) {
            return next(new AppError("Invalid team member details. Name and Email are required.", 400));
          }

          const normalizedEmail = String(member.email).trim().toLowerCase();
          if (invitedEmails.has(normalizedEmail)) {
            return next(new AppError("Each team member must have a unique email address.", 400));
          }
          invitedEmails.add(normalizedEmail);

          // Check if user already exists in DB.
          const dbUser = await User.findOne({ email: normalizedEmail });
          const activeMembership = await Registration.findOne({
            event: event._id,
            status: { $in: ["pending", "registered", "waitlisted", "offered"] },
            $or: [
              { "teamMembers.email": normalizedEmail },
              ...(dbUser ? [{ participant: dbUser._id }] : []),
            ],
          });

          if (activeMembership) {
            return next(
              new AppError(
                "A team member already has an active registration or invitation for this event.",
                400
              )
            );
          }

          formattedMembers.push({
            name: member.name.trim(),
            email: normalizedEmail,
            status: "pending",
            user: dbUser ? dbUser._id : null
          });
        }

        const registration = await runInEventTransaction(async (session) => {
          // Serialize invite membership checks with participant registration changes.
          await Event.updateOne(
            { _id: event._id },
            { $inc: { registrationRevision: 1 } },
            { session }
          );

          const currentExisting = await Registration.findOne({
            event: event._id,
            participant: req.user.id,
          }).session(session);

          if (currentExisting && currentExisting.status !== "cancelled") {
            throw new AppError(
              "You are already registered (or have a pending registration) for this event.",
              400
            );
          }

          const currentLeaderMembership = await Registration.findOne({
            event: event._id,
            "teamMembers.email": req.user.email.toLowerCase(),
            participant: { $ne: req.user.id },
            status: { $in: ["pending", "registered", "waitlisted", "offered"] },
          }).session(session);

          if (currentLeaderMembership) {
            throw new AppError(
              "You already have an active team invitation or registration for this event.",
              400
            );
          }

          for (const teammate of formattedMembers.slice(1)) {
            const normalizedEmail = teammate.email.toLowerCase();
            const dbUser = await User.findOne({ email: normalizedEmail }).session(session);
            if (dbUser) teammate.user = dbUser._id;

            const activeMembership = await Registration.findOne({
              event: event._id,
              status: { $in: ["pending", "registered", "waitlisted", "offered"] },
              $or: [
                { "teamMembers.email": normalizedEmail },
                ...(dbUser ? [{ participant: dbUser._id }] : []),
              ],
            }).session(session);

            if (activeMembership) {
              throw new AppError(
                "A team member already has an active registration or invitation for this event.",
                400
              );
            }
          }

          if (currentExisting) {
            currentExisting.status = "pending";
            currentExisting.registrationType = "team";
            currentExisting.teamName = teamName.trim();
            currentExisting.teamMembers = formattedMembers;
            currentExisting.registeredAt = new Date();
            currentExisting.waitlistedAt = null;
            return currentExisting.save({ session });
          }

          const created = await Registration.create(
            [{
              event: event._id,
              participant: req.user.id,
              registrationType: "team",
              teamName: teamName.trim(),
              teamMembers: formattedMembers,
              status: "pending",
              waitlistedAt: null,
            }],
            { session }
          );
          return created[0];
        });

        // Dispatch invitation emails to teammates
        const clientUrl = process.env.CLIENT_URL || "http://localhost:5173";
        for (const member of registration.teamMembers) {
          if (member.status === "pending") {
            const acceptUrl = `${req.protocol}://${req.get("host")}/api/registrations/invitation/${registration._id}/respond?email=${encodeURIComponent(member.email)}&action=accept`;
            const declineUrl = `${req.protocol}://${req.get("host")}/api/registrations/invitation/${registration._id}/respond?email=${encodeURIComponent(member.email)}&action=decline`;

            try {
              await emailService.sendTeamInvitationEmail(
                member.email,
                member.name,
                req.user.name,
                event.title,
                acceptUrl,
                declineUrl
              );
            } catch (mailErr) {
              console.error(
                `Failed to send team invitation email for registration ${registration._id}:`,
                mailErr?.message || mailErr
              );
            }
          }
        }

        return res.status(201).json({
          success: true,
          message: "Team registration pending. Invitations have been sent; when all teammates accept, the full team will be confirmed if capacity is available or added to the waitlist as one entry.",
          registration,
        });
      }

      return next(new AppError("Invalid registration type selected.", 400));
    } catch (err) {
      if (err.code === 11000) {
        return next(new AppError("You are already registered for this event.", 400));
      }
      next(err);
    }
  }
);

// @route   GET /api/registrations/invitation/:regId/respond
// @desc    Public webhook to accept or decline a team invitation
router.get("/invitation/:regId/respond", async (req, res, next) => {
  try {
    const { regId } = req.params;
    const { email, action } = req.query;
    const clientUrl = process.env.CLIENT_URL || "http://localhost:5173";

    if (!email || !action || !["accept", "decline"].includes(action)) {
      return res.redirect(`${clientUrl}/invitation-response?status=error&message=Invalid parameters.`);
    }

    const registration = await Registration.findById(regId)
      .populate("event")
      .populate("participant", "name email");

    if (!registration) {
      return res.redirect(`${clientUrl}/invitation-response?status=error&message=Invitation not found.`);
    }

    if (registration.status === "cancelled") {
      return res.redirect(`${clientUrl}/invitation-response?status=error&message=This team registration has been cancelled.`);
    }

    const member = registration.teamMembers.find(
      (m) => m.email.toLowerCase() === email.toLowerCase()
    );

    if (!member) {
      return res.redirect(`${clientUrl}/invitation-response?status=error&message=You are not part of this team invite.`);
    }

    if (member.status !== "pending") {
      return res.redirect(
        `${clientUrl}/invitation-response?status=error&message=You have already ${member.status} this invitation.`
      );
    }

    const event = registration.event;

    if (action === "accept") {
      const outcome = await runInEventTransaction(async (session) => {
        const current = await Registration.findById(regId).session(session);
        if (!current || current.status === "cancelled") {
          return { error: "This team registration has been cancelled." };
        }

        const currentMember = current.teamMembers.find(
          (entry) => entry.email.toLowerCase() === email.toLowerCase()
        );
        if (!currentMember || currentMember.status !== "pending") {
          return { error: "You have already responded to this invitation." };
        }

        // Revalidate the event inside the transaction: an invitation must not complete a
        // registration (reserve a seat or join the waitlist) once the event has closed.
        const currentEvent = await Event.findById(current.event).session(session);
        const closedReason = getRegistrationClosedReason(currentEvent);
        if (closedReason) {
          return { error: `This invitation can no longer be accepted. ${closedReason}` };
        }

        currentMember.status = "accepted";
        const dbUser = await User.findOne({ email: email.toLowerCase() }).session(session);
        if (dbUser) {
          currentMember.user = dbUser._id;
        }

        const allAccepted = current.teamMembers.every(
          (entry) => entry.status === "accepted"
        );
        let promoted = [];

        if (allAccepted) {
          const now = new Date();
          const queuedAhead = await Registration.exists({
            event: current.event,
            status: "waitlisted",
          }).session(session);

          if (queuedAhead) {
            // Preserve FIFO order: complete teams join behind existing waitlist entries.
            current.status = "waitlisted";
            current.waitlistedAt = now;
            await current.save({ session });
            promoted = await promoteWaitlistedInSession(current.event, session);
          } else {
            const reservation = await reserveSeatsInSession(
              current.event,
              getRegistrationSeatCount(current),
              session
            );
            current.status = reservation ? "registered" : "waitlisted";
            current.registeredAt = now;
            current.waitlistedAt = reservation ? null : now;
            await current.save({ session });
          }
        } else {
          await current.save({ session });
        }

        const latest = await Registration.findById(current._id).session(session);
        return {
          registration: latest,
          allAccepted,
          promoted,
        };
      });

      if (outcome.error) {
        return res.redirect(
          `${clientUrl}/invitation-response?status=error&message=${encodeURIComponent(outcome.error)}`
        );
      }

      const finalRegistration = outcome.registration;
      if (outcome.allAccepted && finalRegistration.status === "registered") {
        const currentTeamWasPromoted = outcome.promoted.some(
          (entry) => entry._id.toString() === finalRegistration._id.toString()
        );

        if (!currentTeamWasPromoted) {
          for (const teamMember of finalRegistration.teamMembers) {
            try {
              await emailService.sendRegistrationConfirmationEmail(
                teamMember.email,
                teamMember.name,
                event.title,
                finalRegistration.teamName
              );
            } catch (mailErr) {
              console.error("Failed to send confirmation email:", mailErr);
            }
          }
        }
      } else if (outcome.allAccepted && finalRegistration.status === "waitlisted") {
        await notifyRegistrationStatus(finalRegistration, event.title);
      }

      const responseStatus = finalRegistration.status === "offered" ? "waitlisted" :
        outcome.allAccepted && finalRegistration.status === "waitlisted"
          ? "waitlisted"
          : outcome.allAccepted && finalRegistration.status === "registered"
            ? "confirmed"
            : "accepted";

      return res.redirect(
        `${clientUrl}/invitation-response?status=${responseStatus}&eventTitle=${encodeURIComponent(event.title)}`
      );
    }

    if (action === "decline") {
      member.status = "declined";
      registration.status = "cancelled";
      await registration.save();

      // Revoke real-time socket authorization for all affected account-linked members
      try {
        const {
          revokeRegistrationAccessForRecord,
          revokeRegistrationAccess,
        } = require("../socket");
        if (typeof revokeRegistrationAccessForRecord === "function") {
          await revokeRegistrationAccessForRecord(registration);
        } else if (typeof revokeRegistrationAccess === "function") {
          revokeRegistrationAccess(registration.event, registration.participant);
          if (member.user) {
            revokeRegistrationAccess(registration.event, member.user);
          }
        }
      } catch (revErr) {
        console.error("Socket revocation error on decline:", revErr);
      }

      // Notify Leader
      try {
        await emailService.sendDeclineNotificationEmail(
          registration.participant.email,
          registration.participant.name,
          member.name,
          event.title
        );
      } catch (mailErr) {
        console.error("Failed to notify leader:", mailErr);
      }

      // Notify Organizer
      const eventOrganizer = await User.findById(event.organizer);
      if (eventOrganizer) {
        try {
          await emailService.sendDeclineNotificationEmail(
            eventOrganizer.email,
            eventOrganizer.name,
            member.name,
            event.title
          );
        } catch (mailErr) {
          console.error("Failed to notify organizer:", mailErr);
        }
      }

      return res.redirect(
        `${clientUrl}/invitation-response?status=declined&eventTitle=${encodeURIComponent(event.title)}`
      );
    }
  } catch (err) {
    next(err);
  }
});

const DEFAULT_REGISTRATIONS_PAGE_SIZE = 10;
const MAX_REGISTRATIONS_PAGE_SIZE = 50;

function myRegistrationsFilter(user) {
  const userId = user.id || user._id;
  const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  return {
    $or: [
      { participant: userId },
      {
        teamMembers: {
          $elemMatch: {
            status: "accepted",
            $or: [{ user: userId }, ...(email ? [{ email }] : [])],
          },
        },
      },
    ],
    status: { $ne: "cancelled" },
  };
}

// @route   GET /api/registrations/my-registrations
// @desc    List paginated events the logged-in participant leads or joined as an accepted team member
router.get(
  "/my-registrations",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const pageParam = parsePaginationParam(req.query.page, "Page", { defaultValue: 1 });
      if (pageParam.error) return next(new AppError(pageParam.error, 400));

      const limitParam = parsePaginationParam(req.query.limit, "Limit", {
        defaultValue: DEFAULT_REGISTRATIONS_PAGE_SIZE,
        max: MAX_REGISTRATIONS_PAGE_SIZE,
      });
      if (limitParam.error) return next(new AppError(limitParam.error, 400));

      const page = pageParam.value;
      const limit = limitParam.value;
      const skip = (page - 1) * limit;
      const filter = myRegistrationsFilter(req.user);

      const [totalCount, registrations] = await Promise.all([
        Registration.countDocuments(filter),
        Registration.find(filter)
          .populate({
            path: "event",
            populate: { path: "organizer", select: "name email" },
          })
          .sort({ registeredAt: -1, _id: -1 })
          .skip(skip)
          .limit(limit),
      ]);

      const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / limit);
      const hasMore = page < totalPages;

      res.status(200).json({
        success: true,
        registrations,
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

router.post("/event/:eventId/confirm-promotion", protect, authorize("participant"), async (req, res, next) => {
  try {
    const registration = await confirmPromotion(req.params.eventId, req.user.id, req.body?.token);
    if (!registration) return next(new AppError("Promotion offer is invalid or expired.", 409));
    res.json({ success: true, registration });
  } catch (err) { next(err); }
});

router.get("/event/:eventId/promotion-offer", protect, authorize("participant"), async (req, res, next) => {
  try {
    const offer = await Registration.findOne({
      event: req.params.eventId,
      participant: req.user.id,
      status: "offered",
      promotionExpiresAt: { $gt: new Date() },
    }).select("+promotionToken");
    if (!offer) return next(new AppError("No active promotion offer.", 404));
    res.json({ success: true, token: offer.promotionToken, expiresAt: offer.promotionExpiresAt });
  } catch (err) { next(err); }
});

// @route   DELETE /api/registrations/event/:eventId
// @desc    Cancel registration for an event
router.delete(
  "/event/:eventId",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const outcome = await runInEventTransaction(async (session) => {
        const registration = await Registration.findOne({
          event: req.params.eventId,
          participant: req.user.id,
        }).session(session);

        if (!registration) {
          throw new AppError("No registration found for this event.", 404);
        }

        const wasRegistered = ["registered", "offered"].includes(registration.status);
        if (wasRegistered) {
          await releaseSeatsInSession(
            registration.event,
            getRegistrationSeatCount(registration),
            session
          );
        }

        registration.status = "cancelled";
        registration.waitlistedAt = null;
        registration.promotionExpiresAt = null;
        registration.promotionToken = null;
        await registration.save({ session });

        const promoted = wasRegistered
          ? await promoteWaitlistedInSession(registration.event, session)
          : [];

        if (wasRegistered) {
          await withdrawIneligibleSeekers(registration, session);
        }

        return { registration, promoted };
      });

      // Revoke real-time socket authorization for all affected account-linked members
      try {
        const {
          revokeRegistrationAccessForRecord,
          revokeRegistrationAccess,
        } = require("../socket");
        if (typeof revokeRegistrationAccessForRecord === "function") {
          await revokeRegistrationAccessForRecord(outcome.registration);
        } else if (typeof revokeRegistrationAccess === "function") {
          revokeRegistrationAccess(outcome.registration.event, req.user.id);
          if (Array.isArray(outcome.registration.teamMembers)) {
            for (const m of outcome.registration.teamMembers) {
              if (m.user) {
                revokeRegistrationAccess(outcome.registration.event, m.user);
              }
            }
          }
        }
      } catch (revErr) {
        console.error("Socket revocation error on cancel:", revErr);
      }

      res.status(200).json({
        success: true,
        message: "Registration cancelled successfully.",
      });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------------------
// Organizer event day check in workflow
//
// Attendance is per participant: a solo registration contributes its
// participant and a team registration contributes every accepted team
// member. Check in and undo are restricted to the event owner, a platform
// admin, or an explicitly authorized check in volunteer for the event.
// ---------------------------------------------------------------------------

async function loadEventForCheckIn(req, res, next, { ownerOnly = false } = {}) {
  if (!isObjectIdLike(req.params.eventId)) {
    next(new AppError("Event not found.", 404));
    return null;
  }
  const event = await Event.findById(new mongoose.Types.ObjectId(req.params.eventId));
  if (!event) {
    next(new AppError("Event not found.", 404));
    return null;
  }
  const authorized = ownerOnly
    ? isEventOwnerOrAdmin(event, req.user)
    : isCheckInAuthorized(event, req.user);
  if (!authorized) {
    next(new AppError("Not authorized to manage check in for this event.", 403));
    return null;
  }
  return event;
}

function parseRosterStatus(req, next) {
  const status = req.query.status === undefined ? "all" : String(req.query.status);
  if (!ROSTER_STATUSES.includes(status)) {
    next(
      new AppError(
        `Status must be one of: ${ROSTER_STATUSES.join(", ")}.`,
        400
      )
    );
    return null;
  }
  return status;
}

// @route   GET /api/registrations/event/:eventId/check-in/roster
// @desc    Paginated attendance roster with checked in filters
router.get(
  "/event/:eventId/check-in/roster",
  checkInLimiter,
  protect,
  async (req, res, next) => {
    try {
      const event = await loadEventForCheckIn(req, res, next);
      if (!event) return;
      const status = parseRosterStatus(req, next);
      if (!status) return;
      const pagination = parsePaginationQuery(req.query, {
        defaultLimit: DEFAULT_LIST_PAGE_SIZE,
        maxLimit: MAX_LIST_PAGE_SIZE,
      });
      if (pagination.error) return next(new AppError(pagination.error, 400));

      const [facetResult] = await Registration.aggregate(
        buildRosterPipeline(event._id, { status, ...pagination })
      ).collation({ locale: "en", strength: 2 });
      const page = formatRosterPage(facetResult, pagination);

      res.status(200).json({
        success: true,
        roster: page.rows,
        summary: page.summary,
        totalCount: page.totalCount,
        totalPages: page.totalPages,
        currentPage: page.currentPage,
        limit: page.limit,
        hasMore: page.hasMore,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/registrations/event/:eventId/check-in/export
// @desc    Export the attendance roster as CSV
router.get(
  "/event/:eventId/check-in/export",
  checkInLimiter,
  protect,
  async (req, res, next) => {
    try {
      const event = await loadEventForCheckIn(req, res, next);
      if (!event) return;
      const status = parseRosterStatus(req, next);
      if (!status) return;

      const safeEventId = String(event._id).replace(/[^a-zA-Z0-9_-]/g, "");

      res.status(200);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="check-in-roster-${safeEventId || "event"}.csv"`
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.write(ROSTER_CSV_HEADER.map((cell) => `"${cell}"`).join(",") + "\r\n");
      const cursor = Registration.aggregate(
        buildRosterExportPipeline(event._id, { status })
      )
        .collation({ locale: "en", strength: 2 })
        .cursor();
      for await (const row of cursor) {
        res.write(rosterRowToCsvLine(row) + "\r\n");
      }
      res.end();
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/registrations/event/:eventId/check-in
// @desc    Check one attendee in. Repeated requests are idempotent and the
//          first actor and time are kept.
router.post("/event/:eventId/check-in", checkInLimiter, protect, async (req, res, next) => {
  try {
    const event = await loadEventForCheckIn(req, res, next);
    if (!event) return;

    const { registrationId, attendeeKey } = req.body || {};
    if (!isObjectIdLike(String(registrationId || "")) || !String(attendeeKey || "").trim()) {
      return next(new AppError("registrationId and attendeeKey are required.", 400));
    }

    const registration = await Registration.findOne({
      _id: new mongoose.Types.ObjectId(registrationId),
      event: event._id,
    }).populate("participant", "name email");
    if (!registration) {
      return next(new AppError("Registration not found for this event.", 404));
    }

    const attendee = findAttendee(registration, attendeeKey);
    if (!attendee) {
      return next(
        new AppError(
          "This attendee cannot be checked in. Only confirmed registrations and accepted team members are eligible.",
          409
        )
      );
    }

    const existing = getCheckIn(registration, attendee.attendeeKey);
    if (existing) {
      return res.status(200).json({
        success: true,
        alreadyCheckedIn: true,
        checkIn: existing,
      });
    }

    const { filter, update } = buildCheckInUpdate({
      registrationId: registration._id,
      eventId: event._id,
      attendee,
      actorId: req.user._id,
      now: new Date(),
    });
    const updated = await Registration.findOneAndUpdate(filter, update, {
      new: true,
    });

    if (!updated) {
      // A concurrent request won, or eligibility changed between the read
      // and the atomic update. Reload to tell the two apart.
      const reloaded = await Registration.findById(registration._id);
      const winner = reloaded && getCheckIn(reloaded, attendee.attendeeKey);
      if (winner) {
        return res.status(200).json({
          success: true,
          alreadyCheckedIn: true,
          checkIn: winner,
        });
      }
      return next(
        new AppError(
          "This attendee cannot be checked in. Only confirmed registrations and accepted team members are eligible.",
          409
        )
      );
    }

    return res.status(201).json({
      success: true,
      alreadyCheckedIn: false,
      checkIn: getCheckIn(updated, attendee.attendeeKey),
    });
  } catch (err) {
    next(err);
  }
});

// @route   DELETE /api/registrations/event/:eventId/check-in
// @desc    Undo one attendee check in. Undoing twice is idempotent.
router.delete("/event/:eventId/check-in", checkInLimiter, protect, async (req, res, next) => {
  try {
    const event = await loadEventForCheckIn(req, res, next);
    if (!event) return;

    const { registrationId, attendeeKey } = req.body || {};
    if (!isObjectIdLike(String(registrationId || "")) || !String(attendeeKey || "").trim()) {
      return next(new AppError("registrationId and attendeeKey are required.", 400));
    }

    const { filter, update } = buildUndoUpdate({
      registrationId,
      eventId: event._id,
      attendeeKey,
    });
    const updated = await Registration.findOneAndUpdate(filter, update, {
      new: true,
    });
    if (!updated) {
      return next(new AppError("Registration not found for this event.", 404));
    }

    return res.status(200).json({
      success: true,
      checkedIn: Boolean(getCheckIn(updated, String(attendeeKey).trim())),
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/registrations/event/:eventId/check-in/volunteers
// @desc    Authorize a check in volunteer by email (event owner or admin)
router.post(
  "/event/:eventId/check-in/volunteers",
  checkInLimiter,
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await loadEventForCheckIn(req, res, next, { ownerOnly: true });
      if (!event) return;

      const email = normalizeEmail(req.body?.email);
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return next(new AppError("A valid volunteer email is required.", 400));
      }
      const alreadyAdded = (event.checkInVolunteers || []).some(
        (volunteer) => normalizeEmail(volunteer.email) === email
      );
      if (alreadyAdded) {
        return res.status(200).json({
          success: true,
          alreadyAuthorized: true,
          checkInVolunteers: event.checkInVolunteers,
        });
      }

      const existingUser = await User.findOne({ email: { $eq: email } }).select("name email");
      event.checkInVolunteers.push({
        user: existingUser?._id || null,
        email,
        name:
          typeof req.body?.name === "string" && req.body.name.trim()
            ? req.body.name.trim()
            : existingUser?.name || "",
        addedAt: new Date(),
      });
      await event.save();

      return res.status(201).json({
        success: true,
        alreadyAuthorized: false,
        checkInVolunteers: event.checkInVolunteers,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   DELETE /api/registrations/event/:eventId/check-in/volunteers/:email
// @desc    Remove a check in volunteer (event owner or admin)
router.delete(
  "/event/:eventId/check-in/volunteers/:email",
  checkInLimiter,
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await loadEventForCheckIn(req, res, next, { ownerOnly: true });
      if (!event) return;

      const email = normalizeEmail(decodeURIComponent(req.params.email));
      event.checkInVolunteers = (event.checkInVolunteers || []).filter(
        (volunteer) => normalizeEmail(volunteer.email) !== email
      );
      await event.save();

      return res.status(200).json({
        success: true,
        checkInVolunteers: event.checkInVolunteers,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/registrations/event/:eventId/waitlist
// @desc    Get one page of the FIFO waitlist for an event (Organizer only)
router.get(
  "/event/:eventId/waitlist",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(new mongoose.Types.ObjectId(req.params.eventId));
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      if (
        req.user.role !== "admin" &&
        event.organizer.toString() !== req.user._id.toString()
      ) {
        return next(new AppError("Not authorized to view the waitlist for this event.", 403));
      }

      const pageParam = parsePaginationParam(req.query.page, "Page", { defaultValue: 1 });
      if (pageParam.error) return next(new AppError(pageParam.error, 400));

      const limitParam = parsePaginationParam(req.query.limit, "Limit", {
        defaultValue: DEFAULT_REGISTRATIONS_PAGE_SIZE,
        max: MAX_REGISTRATIONS_PAGE_SIZE,
      });
      if (limitParam.error) return next(new AppError(limitParam.error, 400));

      const page = pageParam.value;
      const limit = limitParam.value;
      const skip = (page - 1) * limit;
      const filter = { event: event._id, status: "waitlisted" };

      const totalCount = await Registration.countDocuments(filter);
      const totalPages = Math.ceil(totalCount / limit);
      // A page past the end is empty without a query, so the offset stays within the queue.
      const waitlist = page > totalPages
        ? []
        : await Registration.find(filter)
            .populate("participant", "name email phone avatar")
            .sort({ waitlistedAt: 1, registeredAt: 1, _id: 1 })
            .skip(skip)
            .limit(limit);

      res.status(200).json({
        success: true,
        count: totalCount, // the whole queue, as before pagination
pendingOffers: await Registration.find({
  event: event._id,
  status: "offered",
})
  .populate("participant", "name email")
  .sort({ promotionExpiresAt: 1 }),
        waitlist: waitlist.map((registration, index) => ({
          ...registration.toObject(),
          queuePosition: skip + index + 1,
          seatsRequired: getRegistrationSeatCount(registration),
        })),
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasMore: page < totalPages,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/registrations/event/:eventId
// @desc    Get all registrations for an event (Organizer only)
router.get(
  "/event/:eventId",
  protect,
  authorize("organizer", "admin"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(new mongoose.Types.ObjectId(req.params.eventId));
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }
      if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized to view registrations for this event.", 403));
      }

      const pagination = parsePaginationQuery(req.query, {
        defaultLimit: DEFAULT_LIST_PAGE_SIZE,
        maxLimit: MAX_LIST_PAGE_SIZE,
      });
      if (pagination.error) {
        return next(new AppError(pagination.error, 400));
      }
      const { page, limit, skip } = pagination;

      const totalCount = await Registration.countDocuments({ event: req.params.eventId });
      const registrations = await Registration.find({
        event: req.params.eventId,
      })
        .populate("participant", "name email phone avatar")
        .sort({ registeredAt: -1 })
        .skip(skip)
        .limit(limit);

      res.status(200).json({
        success: true,
        registrations,
        totalPages: Math.ceil(totalCount / limit),
        currentPage: page,
        totalCount
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/registrations/check/:eventId
// @desc    Check if the logged-in user is registered for an event
router.get(
  "/check/:eventId",
  protect,
  async (req, res, next) => {
    try {
      const registration = await Registration.findOne({
        event: req.params.eventId,
        $or: [
          { participant: req.user.id },
          { "teamMembers.email": req.user.email }
        ],
        status: { $in: ["pending", "registered", "waitlisted", "offered"] },
      });

      res.status(200).json({
        success: true,
        isRegistered: !!registration && registration.status === "registered",
        isPending: !!registration && ["pending", "offered"].includes(registration.status),
        isOffered: !!registration && registration.status === "offered",
        isWaitlisted: !!registration && registration.status === "waitlisted",
        registration: registration || null,
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
module.exports.DEFAULT_REGISTRATIONS_PAGE_SIZE = DEFAULT_REGISTRATIONS_PAGE_SIZE;
module.exports.MAX_REGISTRATIONS_PAGE_SIZE = MAX_REGISTRATIONS_PAGE_SIZE;
