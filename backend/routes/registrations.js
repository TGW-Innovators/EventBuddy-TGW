const express = require("express");
const router = express.Router();
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const User = require("../models/User");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const emailService = require("../utils/emailService");

async function getOccupiedParticipantCount(eventId, session) {
  const activeRegistrations = await Registration.find(
    { event: eventId, status: { $in: ["registered", "pending"] } },
    "registrationType teamMembers"
  ).session(session).lean();

  return activeRegistrations.reduce((total, registration) => {
    if (registration.registrationType === "team" && registration.teamMembers?.length) {
      return total + registration.teamMembers.length;
    }
    return total + 1;
  }, 0);
}

async function getTeamMembers(teamName, teamMembers, event, leader, session) {
  if (typeof teamName !== "string" || !teamName.trim()) {
    throw new AppError("Team name is required for team registration.", 400);
  }
  if (!Array.isArray(teamMembers) || teamMembers.length === 0) {
    throw new AppError("Please add team members for team registration.", 400);
  }

  const totalTeamSize = teamMembers.length + 1;
  if (totalTeamSize < event.minTeamSize || totalTeamSize > event.maxTeamSize) {
    throw new AppError(
      `Invalid team size. Must be between ${event.minTeamSize} and ${event.maxTeamSize} members.`,
      400
    );
  }

  const members = [{
    name: leader.name,
    email: leader.email,
    status: "accepted",
    user: leader.id,
  }];

  for (const member of teamMembers) {
    if (typeof member?.name !== "string" || !member.name.trim() ||
        typeof member.email !== "string" || !member.email.trim()) {
      throw new AppError("Invalid team member details. Name and Email are required.", 400);
    }
    const email = member.email.trim().toLowerCase();
    if (email === leader.email.toLowerCase()) {
      throw new AppError("Do not add yourself to the team members list.", 400);
    }

    const user = await User.findOne({ email }).select("_id").session(session);
    members.push({ name: member.name.trim(), email, status: "pending", user: user?._id ?? null });
  }
  return members;
}

// @route   POST /api/registrations/event/:eventId
// @desc    Register for an event (Solo or Team format)
router.post(
  "/event/:eventId",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const { registrationType, teamName, teamMembers } = req.body;
      const isTeam = registrationType === "team";
      const { event, registration } = await Event.db.transaction(async (session) => {
        // Every reservation writes the same event document before reading occupied seats.
        // MongoDB retries conflicting transactions against a fresh snapshot.
        const event = await Event.findByIdAndUpdate(
          req.params.eventId,
          { $inc: { registrationRevision: 1 } },
          { session, timestamps: false }
        );
        if (!event) {
          throw new AppError("Event not found.", 404);
        }
        if (event.status !== "published") {
          throw new AppError("This event workspace is not accepting registrations.", 400);
        }

        const now = new Date();
        if (event.registrationStart && event.registrationStart > now) {
          throw new AppError("Registration period has not opened yet.", 400);
        }
        if (event.registrationEnd && event.registrationEnd < now) {
          throw new AppError("Registration period has concluded.", 400);
        }

        const key = { event: event._id, participant: req.user.id };
        const existing = await Registration.findOne(key).session(session);
        if (existing && existing.status !== "cancelled") {
          throw new AppError("You are already registered (or have a pending registration) for this event.", 400);
        }
        if (!isTeam && registrationType !== "solo") {
          throw new AppError("Invalid registration type selected.", 400);
        }
        if (isTeam && !event.allowTeam) {
          throw new AppError("This event does not permit Team registrations.", 400);
        }
        if (!isTeam && !event.allowSolo) {
          throw new AppError("This event does not permit Solo registrations.", 400);
        }

        const members = isTeam ? await getTeamMembers(teamName, teamMembers, event, req.user, session) : [];
        if (event.maxParticipants) {
          const occupiedSeats = await getOccupiedParticipantCount(event._id, session);
          if (occupiedSeats + (isTeam ? members.length : 1) > event.maxParticipants) {
            throw new AppError("This event is fully booked.", 400);
          }
        }

        const registration = existing ?? new Registration(key);
        registration.set({
          registrationType,
          status: isTeam ? "pending" : "registered",
          teamName: isTeam ? teamName.trim() : "",
          teamMembers: members,
          registeredAt: now,
        });
        await registration.save({ session });
        return { event, registration };
      }, {
        readPreference: "primary",
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
      });

      if (!isTeam) {
        try {
          await emailService.sendRegistrationConfirmationEmail(req.user.email, req.user.name, event.title);
        } catch (mailErr) {
          console.error("Failed to send confirmation email:", mailErr);
        }
        return res.status(201).json({
          success: true,
          message: "Registered successfully as a Solo competitor!",
          registration,
        });
      }

      // Notify only after commit, since the transaction callback can be retried.
      for (const member of registration.teamMembers) {
        if (member.status === "pending") {
          const invitationUrl = `${req.protocol}://${req.get("host")}/api/registrations/invitation/${registration._id}/respond?email=${encodeURIComponent(member.email)}`;
          try {
            await emailService.sendTeamInvitationEmail(
              member.email,
              member.name,
              req.user.name,
              event.title,
              `${invitationUrl}&action=accept`,
              `${invitationUrl}&action=decline`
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
        message: "Team registration pending. Invitations sent to all teammates.",
        registration,
      });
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

    const { registration, member, error } = await Registration.db.transaction(async (session) => {
      const registration = await Registration.findById(regId)
        .session(session)
        .populate({ path: "event", ordered: true })
        .populate("participant", "name email");

      if (!registration) {
        return { error: "Invitation not found." };
      }
      if (registration.status === "cancelled") {
        return { error: "This team registration has been cancelled." };
      }

      const member = registration.teamMembers.find(
        (member) => member.email.toLowerCase() === email.toLowerCase()
      );
      if (!member) {
        return { error: "You are not part of this team invite." };
      }
      if (member.status !== "pending") {
        return { error: `You have already ${member.status} this invitation.` };
      }
      if (registration.status !== "pending") {
        return { error: "This team registration has no pending invitations." };
      }

      // A write conflict with cancellation or re-registration retries the invitation
      // against the current record, so stale acceptance cannot restore released seats.
      if (action === "accept") {
        member.status = "accepted";
        const user = await User.findOne({ email: email.toLowerCase() }).select("_id").session(session);
        if (user) {
          member.user = user._id;
        }
        if (registration.teamMembers.every((member) => member.status === "accepted")) {
          registration.status = "registered";
        }
      } else {
        member.status = "declined";
        registration.status = "cancelled";
      }

      await registration.save({ session });
      return { registration, member };
    });
    if (error) {
      return res.redirect(`${clientUrl}/invitation-response?status=error&message=${encodeURIComponent(error)}`);
    }

    const event = registration.event;
    if (action === "accept") {
      if (registration.status === "registered") {
        for (const member of registration.teamMembers) {
          try {
            await emailService.sendRegistrationConfirmationEmail(member.email, member.name, event.title, registration.teamName);
          } catch (mailErr) {
            console.error("Failed to send confirmation email:", mailErr);
          }
        }
      }
      return res.redirect(
        `${clientUrl}/invitation-response?status=accepted&eventTitle=${encodeURIComponent(event.title)}`
      );
    }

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
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/registrations/my-registrations
// @desc    List all events the logged-in participant is registered for
router.get(
  "/my-registrations",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const registrations = await Registration.find({
        $or: [
          { participant: req.user.id },
          { "teamMembers.email": req.user.email }
        ],
        status: { $ne: "cancelled" },
      })
        .populate({
          path: "event",
          populate: { path: "organizer", select: "name email" },
        })
        .sort({ registeredAt: -1 });

      res.status(200).json({
        success: true,
        registrations,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   DELETE /api/registrations/event/:eventId
// @desc    Cancel registration for an event
router.delete(
  "/event/:eventId",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const registration = await Registration.findOne({
        event: req.params.eventId,
        participant: req.user.id,
      });

      if (!registration) {
        return next(new AppError("No registration found for this event.", 404));
      }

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
          revokeRegistrationAccess(registration.event, req.user.id);
          if (Array.isArray(registration.teamMembers)) {
            for (const m of registration.teamMembers) {
              if (m.user) {
                revokeRegistrationAccess(registration.event, m.user);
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

// @route   GET /api/registrations/event/:eventId
// @desc    Get all registrations for an event (Organizer only)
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
        return next(new AppError("Not authorized to view registrations for this event.", 403));
      }

      const page = parseInt(req.query.page, 10) || 1;
      const limit = parseInt(req.query.limit, 10) || 20;
      const skip = (page - 1) * limit;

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
        status: { $in: ["pending", "registered"] },
      });

      res.status(200).json({
        success: true,
        isRegistered: !!registration && registration.status === "registered",
        isPending: !!registration && registration.status === "pending",
        registration: registration || null,
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
