const mongoose = require("mongoose");
const express = require("express");
const router = express.Router();
const Community = require("../models/Community");
const Message = require("../models/Message");
const Poll = require("../models/Poll");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const { protect } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const {
  verifyCommunityChannelAccess,
  reconcileCommunityChannels,
} = require("../socket");
const {
  canManageCommunityChannels,
  isDefaultChannel,
  validateCreateChannelPayload,
  validateUpdateChannelPayload,
  validateArchiveChannelPayload,
} = require("../utils/communityChannels");

const DEFAULT_MESSAGE_LIMIT = 50;
const MAX_MESSAGE_LIMIT = 100;
const MAX_CURSOR_LENGTH = 256;

function parseMessageLimit(rawLimit) {
  if (
    rawLimit === undefined ||
    rawLimit === null ||
    (typeof rawLimit === "string" && rawLimit.trim() === "")
  ) {
    return { valid: true, value: DEFAULT_MESSAGE_LIMIT };
  }

  if (typeof rawLimit !== "string") {
    return { valid: false, message: "Invalid limit: must be a positive integer." };
  }

  const trimmed = rawLimit.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, message: "Invalid limit: must be a positive integer." };
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { valid: false, message: "Invalid limit: must be a positive integer." };
  }

  return { valid: true, value: Math.min(parsed, MAX_MESSAGE_LIMIT) };
}

function encodeMessageCursor(message) {
  if (!message || !message._id || !message.createdAt) {
    return null;
  }

  const createdAt = new Date(message.createdAt);
  if (Number.isNaN(createdAt.getTime())) {
    return null;
  }

  const payload = JSON.stringify({
    createdAt: createdAt.toISOString(),
    id: message._id.toString(),
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

function decodeMessageCursor(rawCursor) {
  if (typeof rawCursor !== "string") {
    return { valid: false, message: "Invalid pagination cursor." };
  }

  const trimmed = rawCursor.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_CURSOR_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(trimmed)
  ) {
    return { valid: false, message: "Invalid pagination cursor." };
  }

  let parsed;
  try {
    const decoded = Buffer.from(trimmed, "base64url").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return { valid: false, message: "Invalid pagination cursor." };
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof parsed.createdAt !== "string" ||
    typeof parsed.id !== "string"
  ) {
    return { valid: false, message: "Invalid pagination cursor." };
  }

  const cursorDate = new Date(parsed.createdAt);
  if (
    Number.isNaN(cursorDate.getTime()) ||
    cursorDate.toISOString() !== parsed.createdAt
  ) {
    return { valid: false, message: "Invalid pagination cursor." };
  }

  const trimmedId = parsed.id.trim();
  if (!/^[a-fA-F0-9]{24}$/.test(trimmedId)) {
    return { valid: false, message: "Invalid pagination cursor." };
  }

  return {
    valid: true,
    createdAt: cursorDate,
    id: new mongoose.Types.ObjectId(trimmedId),
  };
}

/**
 * Checks whether an authenticated user is authorized to access and participate
 * in an event community space.
 * Authorization requires:
 * 1. Admin or event organizer
 * 2. Assigned judge
 * 3. Confirmed registered participant
 */
const verifyCommunityEventAccess = async (event, user) => {
  if (!user || user.isVerified === false) {
    return {
      allowed: false,
      status: 401,
      message: "Verified authentication required to access community space.",
    };
  }

  if (!event) {
    return {
      allowed: false,
      status: 404,
      message: "Event not found.",
    };
  }

  // Draft event protection
  if (event.status === "draft") {
    if (
      user.role === "admin" ||
      (event.organizer && event.organizer.toString() === user._id.toString())
    ) {
      return { allowed: true, role: user.role === "admin" ? "admin" : "organizer" };
    }
    return {
      allowed: false,
      status: 403,
      message: "Draft events are not accessible.",
    };
  }

  // Cancelled event protection
  if (event.status === "cancelled") {
    if (
      user.role === "admin" ||
      (event.organizer && event.organizer.toString() === user._id.toString())
    ) {
      return { allowed: true, role: user.role === "admin" ? "admin" : "organizer" };
    }
    return {
      allowed: false,
      status: 403,
      message: "Forbidden: This event has been cancelled.",
    };
  }

  // Admin override
  if (user.role === "admin") {
    return { allowed: true, role: "admin" };
  }

  // Event organizer
  if (event.organizer && event.organizer.toString() === user._id.toString()) {
    return { allowed: true, role: "organizer" };
  }

  // Assigned judge panel
  if (
    event.judges &&
    event.judges.some(
      (j) =>
        (j.user && j.user.toString() === user._id.toString()) ||
        (user.email &&
          j.email &&
          j.email.toLowerCase() === user.email.toLowerCase())
    )
  ) {
    return { allowed: true, role: "moderator" };
  }

  // Confirmed registered participant
  const registration = await Registration.findOne({
    event: event._id,
    $or: [
      { participant: user._id },
      { "teamMembers.user": user._id },
      ...(user.email
        ? [{ "teamMembers.email": user.email.toLowerCase() }]
        : []),
    ],
    status: "registered",
  });

  if (registration) {
    return { allowed: true, role: "member", registration };
  }

  return {
    allowed: false,
    status: 403,
    message:
      "Forbidden: You must have a confirmed registration or organizer privileges to access this community space.",
  };
};

const DUPLICATE_KEY_ERROR = 11000;

/**
 * Returns the event's community, creating it on first access.
 * Two first-time requests can both miss the read and race to create; the unique
 * event index lets only one insert win. The loser recovers by re-reading the
 * winning document instead of failing with a duplicate-key error.
 */
async function getOrCreateEventCommunity(event) {
  const existing = await Community.findOne({ event: event._id });
  if (existing) return existing;

  try {
    return await Community.create({
      event: event._id,
      name: `${event.title} Community`,
      description: `Official collaboration space for ${event.title}`,
      avatar: event.bannerUrl || "",
      members: [
        {
          user: event.organizer,
          role: "admin",
          joinedAt: new Date(),
        },
      ],
    });
  } catch (err) {
    if (err?.code !== DUPLICATE_KEY_ERROR) throw err;
    const winner = await Community.findOne({ event: event._id });
    if (!winner) throw err;
    return winner;
  }
}

// @route   GET /api/community/event/:eventId
// @desc    Get or auto-create community for an event with strict authorization
router.get("/event/:eventId", protect, async (req, res, next) => {
  try {
    const { eventId } = req.params;
    const event = await Event.findById(eventId).select(
      "_id title organizer visibility status bannerUrl judges"
    );
    if (!event) return next(new AppError("Event not found.", 404));

    // Verify user authorization for this event community
    const authCheck = await verifyCommunityEventAccess(event, req.user);
    if (!authCheck.allowed) {
      return next(new AppError(authCheck.message, authCheck.status));
    }

    // Race-safe: concurrent first-time requests all resolve to the single winning community.
    const community = await getOrCreateEventCommunity(event);

    // Check if current authorized user is in members list; if not, add with appropriate role
    const isMember = community.members.some(
      (m) => m.user && m.user.toString() === req.user._id.toString()
    );

    if (!isMember) {
      community.members.push({
        user: req.user._id,
        role: authCheck.role || "member",
        joinedAt: new Date(),
      });
      await community.save();
    }

    // Populate members without exposing sensitive email PII
    await community.populate("members.user", "name avatar role");

    res.status(200).json({
      success: true,
      community,
      currentUserRole: authCheck.role || "member",
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Verifies that the authenticated user is an admin, event organizer, or
 * assigned moderator for the given community.
 */
async function verifyCommunityManagerAccess(communityId, user) {
  if (!mongoose.Types.ObjectId.isValid(communityId) && typeof communityId !== "string") {
    return { allowed: false, status: 400, message: "Invalid community ID." };
  }

  const community = await Community.findById(communityId).populate(
    "event",
    "_id title organizer visibility status judges"
  );

  if (!community || !community.event) {
    return { allowed: false, status: 404, message: "Community not found." };
  }

  const authCheck = await verifyCommunityEventAccess(community.event, user);
  if (!authCheck.allowed) {
    return {
      allowed: false,
      status: authCheck.status || 403,
      message: authCheck.message,
    };
  }

  if (!canManageCommunityChannels(authCheck.role)) {
    return {
      allowed: false,
      status: 403,
      message:
        "Forbidden: Only organizers, moderators, and administrators can manage community channels.",
    };
  }

  return { allowed: true, community, role: authCheck.role };
}

// @route   POST /api/community/:communityId/channels
// @desc    Create a new non-default channel (Organizers, moderators, and admins only)
router.post("/:communityId/channels", protect, async (req, res, next) => {
  try {
    const { communityId } = req.params;
    const access = await verifyCommunityManagerAccess(communityId, req.user);
    if (!access.allowed) {
      return next(new AppError(access.message, access.status));
    }

    const { community } = access;
    const validated = validateCreateChannelPayload(
      req.body,
      community.channels || []
    );
    if (validated.error) {
      return next(new AppError(validated.error, validated.status || 400));
    }

    community.channels.push(validated.channel);
    await community.save();

    const createdChannel =
      community.channels[community.channels.length - 1] || validated.channel;

    await reconcileCommunityChannels(community._id, {
      action: "created",
      channelId: createdChannel.id,
    });

    res.status(201).json({
      success: true,
      channel: createdChannel,
      channels: community.channels,
    });
  } catch (err) {
    next(err);
  }
});

// @route   PATCH /api/community/:communityId/channels/:channelId
// @desc    Update a non-default channel's name, type, or description (Organizers, moderators, and admins only)
router.patch(
  "/:communityId/channels/:channelId",
  protect,
  async (req, res, next) => {
    try {
      const { communityId, channelId } = req.params;
      const access = await verifyCommunityManagerAccess(communityId, req.user);
      if (!access.allowed) {
        return next(new AppError(access.message, access.status));
      }

      const { community } = access;
      const channel =
        community.channels &&
        community.channels.find((c) => c.id === channelId);

      if (!channel) {
        return next(new AppError("Channel not found in this community.", 404));
      }

      if (isDefaultChannel(channel)) {
        return next(
          new AppError("Default channels cannot be modified or archived.", 400)
        );
      }

      const validated = validateUpdateChannelPayload(req.body);
      if (validated.error) {
        return next(new AppError(validated.error, 400));
      }

      const { name, type, description } = validated.updates;
      if (name !== undefined) channel.name = name;
      if (type !== undefined) channel.type = type;
      if (description !== undefined) channel.description = description;

      await community.save();

      await reconcileCommunityChannels(community._id, {
        action: "updated",
        channelId: channel.id,
      });

      res.status(200).json({
        success: true,
        channel,
        channels: community.channels,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   PATCH /api/community/:communityId/channels/:channelId/archive
// @desc    Archive or unarchive a non-default channel (Organizers, moderators, and admins only)
router.patch(
  "/:communityId/channels/:channelId/archive",
  protect,
  async (req, res, next) => {
    try {
      const { communityId, channelId } = req.params;
      const access = await verifyCommunityManagerAccess(communityId, req.user);
      if (!access.allowed) {
        return next(new AppError(access.message, access.status));
      }

      const { community } = access;
      const channel =
        community.channels &&
        community.channels.find((c) => c.id === channelId);

      if (!channel) {
        return next(new AppError("Channel not found in this community.", 404));
      }

      if (isDefaultChannel(channel)) {
        return next(
          new AppError("Default channels cannot be modified or archived.", 400)
        );
      }

      const validated = validateArchiveChannelPayload(req.body);
      if (validated.error) {
        return next(new AppError(validated.error, 400));
      }

      const { isArchived } = validated;
      channel.isArchived = isArchived;
      channel.archivedAt = isArchived ? new Date() : null;
      channel.archivedBy = isArchived ? req.user._id : null;

      await community.save();

      await reconcileCommunityChannels(community._id, {
        action: isArchived ? "archived" : "unarchived",
        channelId: channel.id,
      });

      res.status(200).json({
        success: true,
        channel,
        channels: community.channels,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/community/:communityId/channel/:channelId/messages
// @desc    Get message history for channel (Authorized community members only)
router.get(
  "/:communityId/channel/:channelId/messages",
  protect,
  async (req, res, next) => {
    try {
      const { communityId, channelId } = req.params;

      const access = await verifyCommunityChannelAccess(
        communityId,
        channelId,
        req.user
      );
      if (!access.allowed) {
        return next(new AppError(access.reason, access.status || 403));
      }

      const limitResult = parseMessageLimit(req.query.limit);
      if (!limitResult.valid) {
        return next(new AppError(limitResult.message, 400));
      }
      const limit = limitResult.value;

      let cursor = null;
      if (
        req.query.before !== undefined &&
        !(typeof req.query.before === "string" && req.query.before.trim() === "")
      ) {
        const cursorResult = decodeMessageCursor(req.query.before);
        if (!cursorResult.valid) {
          return next(new AppError(cursorResult.message, 400));
        }
        cursor = cursorResult;
      }

      const filter = {
        community: communityId,
        channel: channelId,
      };

      if (cursor) {
        filter.createdAt = { $lte: cursor.createdAt };
        filter.$or = [
          { createdAt: { $lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
        ];
      }

      const rawMessages = await Message.find(filter)
        .populate("sender", "name avatar role")
        .populate("replyTo", "content sender")
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1);

      const hasMore = rawMessages.length > limit;
      const pageDesc = hasMore ? rawMessages.slice(0, limit) : rawMessages;
      const messages = [...pageDesc].reverse();
      const nextCursor =
        hasMore && messages.length > 0
          ? encodeMessageCursor(messages[0])
          : null;

      res.status(200).json({
        success: true,
        messages,
        pagination: {
          limit,
          hasMore,
          nextCursor,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/community/:communityId/channel/:channelId/messages
// @desc    Send a message in a channel (Authorized members only, role-checked for announcement channels)
router.post(
  "/:communityId/channel/:channelId/messages",
  protect,
  async (req, res, next) => {
    try {
      const { communityId, channelId } = req.params;
      const { content, attachments, replyTo } = req.body;

      const access = await verifyCommunityChannelAccess(
        communityId,
        channelId,
        req.user
      );
      if (!access.allowed) {
        return next(new AppError(access.reason, access.status || 403));
      }

      if (!content || !content.trim()) {
        return next(new AppError("Message content cannot be empty.", 400));
      }

      // Restrict announcement channels to organizers, moderators, and administrators
      const channel =
        access.channel ||
        (access.community.channels &&
          access.community.channels.find((c) => c.id === channelId));

      if (channel && channel.isArchived) {
        return next(
          new AppError("Forbidden: This channel is archived and read-only.", 403)
        );
      }

      if (
        channel &&
        channel.type === "announcement" &&
        !["admin", "organizer", "moderator"].includes(access.role)
      ) {
        return next(
          new AppError(
            "Forbidden: Only organizers and moderators can post messages in announcement channels.",
            403
          )
        );
      }

      const message = await Message.create({
        community: communityId,
        channel: channelId,
        sender: req.user._id,
        content: content.trim(),
        attachments: attachments || [],
        replyTo: replyTo || null,
      });

      // Populate sender with sanitized public profile fields (no email)
      await message.populate("sender", "name avatar role");
      if (replyTo) {
        await message.populate("replyTo", "content sender");
      }

      // Emit real-time message via socket
      try {
        const { getIO } = require("../socket");
        const io = getIO();
        if (io) {
          io.to(`channel_${communityId}_${channelId}`).emit(
            "chat_message",
            message
          );
          io.to(`community_${communityId}`).emit("community_activity", {
            channelId,
            activityType: "new_message",
            createdAt: message.createdAt,
          });
        }
      } catch (sErr) {
        console.error("Socket chat emit error:", sErr);
      }

      res.status(201).json({
        success: true,
        message,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/community/messages/:messageId/react
// @desc    Toggle an emoji reaction on a message (Authorized members only)
router.post("/messages/:messageId/react", protect, async (req, res, next) => {
  try {
    const { messageId } = req.params;
    const { emoji } = req.body;

    if (!emoji) return next(new AppError("Emoji is required.", 400));

    const message = await Message.findById(messageId);
    if (!message) return next(new AppError("Message not found.", 404));

    // Verify user authorization for this community and channel
    const access = await verifyCommunityChannelAccess(
      message.community,
      message.channel,
      req.user
    );
    if (!access.allowed) {
      return next(new AppError(access.reason, access.status || 403));
    }

    if (access.channel?.isArchived) {
      return next(
        new AppError("Forbidden: This channel is archived and read-only.", 403)
      );
    }

    const reactionIndex = message.reactions.findIndex((r) => r.emoji === emoji);
    const userId = req.user._id;

    if (reactionIndex > -1) {
      const userIndex = message.reactions[reactionIndex].users.indexOf(userId);
      if (userIndex > -1) {
        // Remove reaction
        message.reactions[reactionIndex].users.splice(userIndex, 1);
        if (message.reactions[reactionIndex].users.length === 0) {
          message.reactions.splice(reactionIndex, 1);
        }
      } else {
        // Add reaction
        message.reactions[reactionIndex].users.push(userId);
      }
    } else {
      // New emoji reaction
      message.reactions.push({ emoji, users: [userId] });
    }

    await message.save();
    await message.populate("sender", "name avatar role");

    // Emit reaction update
    try {
      const { getIO } = require("../socket");
      const io = getIO();
      if (io) {
        io.to(`channel_${message.community}_${message.channel}`).emit(
          "message_reaction",
          {
            messageId: message._id,
            reactions: message.reactions,
          }
        );
      }
    } catch (sErr) {
      console.error("Socket reaction emit error:", sErr);
    }

    res.status(200).json({
      success: true,
      reactions: message.reactions,
    });
  } catch (err) {
    next(err);
  }
});

const { isPollExpired, serializePoll } = require("../utils/pollStatus");

// @route   GET /api/community/:communityId/channel/:channelId/polls
// @desc    Get all polls for a channel (Authorized members only)
router.get(
  "/:communityId/channel/:channelId/polls",
  protect,
  async (req, res, next) => {
    try {
      const { communityId, channelId } = req.params;

      const access = await verifyCommunityChannelAccess(
        communityId,
        channelId,
        req.user
      );
      if (!access.allowed) {
        return next(new AppError(access.reason, access.status || 403));
      }

      const polls = await Poll.find({
        community: communityId,
        channel: channelId,
      })
        .populate("creator", "name avatar role")
        .sort({ createdAt: -1 });

      res.status(200).json({
        success: true,
        polls: polls.map(poll => serializePoll(poll)),
      });
    } catch (err) {
      next(err);
    }
  }
);

const MIN_POLL_OPTIONS = 2;
const MAX_POLL_OPTIONS = 10;
const MAX_POLL_QUESTION_LENGTH = 300;
const MAX_POLL_OPTION_LENGTH = 100;

function parseStrictDate(raw) {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : new Date(raw.getTime());
  }
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoMatch =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(
      trimmed
    );
  if (!isoMatch) return null;

  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  if (isoMatch[4] !== undefined) {
    const hour = Number(isoMatch[4]);
    const minute = Number(isoMatch[5]);
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Validate and normalize poll creation payload.
 * Returns { error } on invalid input or { question, options, expiresAt } on success.
 */
function validatePollPayload({ question, options, expiresAt }) {
  if (typeof question !== "string" || !question.trim()) {
    return { error: "Poll question is required." };
  }
  const normalizedQuestion = question.trim();
  if (normalizedQuestion.length > MAX_POLL_QUESTION_LENGTH) {
    return {
      error: `Poll question cannot exceed ${MAX_POLL_QUESTION_LENGTH} characters.`,
    };
  }

  if (!Array.isArray(options) || options.length < MIN_POLL_OPTIONS) {
    return { error: `At least ${MIN_POLL_OPTIONS} poll options are required.` };
  }
  if (options.length > MAX_POLL_OPTIONS) {
    return { error: `A poll cannot have more than ${MAX_POLL_OPTIONS} options.` };
  }

  const normalizedOptions = [];
  const seenOptions = new Set();
  for (const opt of options) {
    if (typeof opt !== "string") {
      return { error: "Each poll option must be a string." };
    }
    const trimmed = opt.trim();
    if (!trimmed) {
      return { error: "Poll options cannot be empty or whitespace-only." };
    }
    if (trimmed.length > MAX_POLL_OPTION_LENGTH) {
      return {
        error: `Each poll option cannot exceed ${MAX_POLL_OPTION_LENGTH} characters.`,
      };
    }
    const key = trimmed.toLowerCase();
    if (seenOptions.has(key)) {
      return { error: "Poll options must be unique." };
    }
    seenOptions.add(key);
    normalizedOptions.push(trimmed);
  }

  let parsedExpiresAt = null;
  if (expiresAt !== undefined && expiresAt !== null && expiresAt !== "") {
    const candidate = parseStrictDate(expiresAt);
    if (!candidate) {
      return { error: "Invalid expiresAt: must be a valid date." };
    }
    parsedExpiresAt = candidate;
  }

  return {
    question: normalizedQuestion,
    options: normalizedOptions,
    expiresAt: parsedExpiresAt,
  };
}

// @route   POST /api/community/:communityId/channel/:channelId/polls
// @desc    Create a new poll (Authorized members only, restricted in announcement channels)
router.post(
  "/:communityId/channel/:channelId/polls",
  protect,
  async (req, res, next) => {
    try {
      const { communityId, channelId } = req.params;
      const { question, options, expiresAt } = req.body;

      const access = await verifyCommunityChannelAccess(
        communityId,
        channelId,
        req.user
      );
      if (!access.allowed) {
        return next(new AppError(access.reason, access.status || 403));
      }

      const validated = validatePollPayload({ question, options, expiresAt });
      if (validated.error) {
        return next(new AppError(validated.error, 400));
      }

      // Restrict poll creation in announcement channels
      const channel =
        access.channel ||
        (access.community.channels &&
          access.community.channels.find((c) => c.id === channelId));

      if (channel && channel.isArchived) {
        return next(
          new AppError("Forbidden: This channel is archived and read-only.", 403)
        );
      }

      if (
        channel &&
        channel.type === "announcement" &&
        !["admin", "organizer", "moderator"].includes(access.role)
      ) {
        return next(
          new AppError(
            "Forbidden: Only organizers and moderators can create polls in announcement channels.",
            403
          )
        );
      }

      const formattedOptions = validated.options.map((text, idx) => ({
        id: `opt_${idx + 1}`,
        text,
        votes: [],
      }));

      const poll = await Poll.create({
        community: communityId,
        channel: channelId,
        creator: req.user._id,
        question: validated.question,
        options: formattedOptions,
        expiresAt: validated.expiresAt,
      });

      await poll.populate("creator", "name avatar role");

      try {
        const { getIO } = require("../socket");
        const io = getIO();
        if (io) {
          io.to(`channel_${communityId}_${channelId}`).emit(
            "poll_created",
            serializePoll(poll)
          );
        }
      } catch (sErr) {
        console.error("Socket poll emit error:", sErr);
      }

      res.status(201).json({
        success: true,
        poll: serializePoll(poll),
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/community/polls/:pollId/vote
// @desc    Vote on a poll option (Authorized community members only)
router.post("/polls/:pollId/vote", protect, async (req, res, next) => {
  try {
    const { pollId } = req.params;
    const { optionId } = req.body;

    if (typeof optionId !== "string" || !optionId.trim()) return next(new AppError("Option ID is required.", 400));

    const poll = await Poll.findById(pollId);
    if (!poll) return next(new AppError("Poll not found.", 404));

    // Verify user authorization for this community and channel
    const access = await verifyCommunityChannelAccess(
      poll.community,
      poll.channel,
      req.user
    );
    if (!access.allowed) {
      return next(new AppError(access.reason, access.status || 403));
    }

    if (access.channel?.isArchived) {
      return next(
        new AppError("Forbidden: This channel is archived and read-only.", 403)
      );
    }

    if (poll.isClosed) return next(new AppError("This poll is closed.", 400));
    if (isPollExpired(poll)) {
      await Poll.updateOne({ _id: poll._id, expiresAt: { $lte: new Date() } }, { $set: { isClosed: true } });
      return next(new AppError("This poll has expired.", 400));
    }

    if (!poll.options.some(opt => opt.id === optionId)) {
      return next(new AppError("Option not found.", 404));
    }

    const updatedPoll = await Poll.castVote(poll, req.user._id, optionId);
    if (!updatedPoll) {
      return next(new AppError("Poll is no longer open or the option is unavailable.", 409));
    }
    await updatedPoll.populate("creator", "name avatar role");

    // Emit live vote update
    try {
      const { getIO } = require("../socket");
      const io = getIO();
      if (io) {
        io.to(`channel_${updatedPoll.community}_${updatedPoll.channel}`).emit(
          "poll_voted",
          serializePoll(updatedPoll)
        );
      }
    } catch (sErr) {
      console.error("Socket poll vote emit error:", sErr);
    }

    res.status(200).json({
      success: true,
      poll: serializePoll(updatedPoll),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
