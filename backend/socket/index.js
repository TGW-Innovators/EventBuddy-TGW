const { Server } = require("socket.io");
const { createAdapter: createRedisAdapter } = require("@socket.io/redis-adapter");
const { createClient: createRedisClient } = require("@redis/client");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const Event = require("../models/Event");
const Community = require("../models/Community");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const Message = require("../models/Message");
const {
  SocketSlidingWindowRateLimiter,
  PresenceTracker,
  fetchMissedMessages,
} = require("../utils/socketRealtimeControls");

let io = null;
const presenceTracker = new PresenceTracker();
const socketRateLimiter = new SocketSlidingWindowRateLimiter({
  windowMs: 10_000,
  maxEvents: 30,
});

const getSocketUser = (socket) => socket?.user || socket?.data?.user || null;

const serializeSocketUser = (user) => ({
  _id: user._id.toString(),
  role: user.role,
  name: user.name,
  email: user.email,
  isVerified: user.isVerified !== false,
});

const userRoom = (userId) => "user_" + userId.toString();

/** Fetches authenticated sockets by private user rooms across all adapter nodes. */
const fetchSocketsForUsers = async (userIds) => {
  if (!io) return [];
  const ids = [...new Set(Array.from(userIds || []).filter(Boolean).map((id) => (id._id || id).toString()))];
  if (ids.length === 0) return [];
  const groups = await Promise.all(ids.map((id) => io.in(userRoom(id)).fetchSockets()));
  const sockets = new Map();
  for (const group of groups) {
    for (const socket of group) {
      const user = getSocketUser(socket);
      if (user?._id && ids.includes(user._id.toString())) sockets.set(socket.id, socket);
    }
  }
  return Array.from(sockets.values());
};

/** Connects the optional Redis adapter before the HTTP server starts listening. */
const configureRedisAdapter = async (socketServer, redisUrl) => {
  const pubClient = createRedisClient({ url: redisUrl });
  const subClient = pubClient.duplicate();
  for (const client of [pubClient, subClient]) {
    client.on("error", (error) => console.error("[Socket.io] Redis client error:", error.message));
  }
  try {
    await Promise.all([pubClient.connect(), subClient.connect()]);
    socketServer.adapter(createRedisAdapter(pubClient, subClient));
    socketServer.redisClients = [pubClient, subClient];
    presenceTracker.setRedisClient(pubClient);
    console.log("[Socket.io] Redis adapter connected; cross-instance sync enabled.");
    return true;
  } catch (error) {
    await Promise.allSettled([pubClient, subClient].map((client) => client.isOpen ? client.quit() : Promise.resolve()));
    throw new Error("Unable to initialize the Socket.IO Redis adapter: " + error.message);
  }
};

/**
 * Checks whether an authenticated user has organizer, administrator, or
 * assigned-judge privileges for a specific event.
 */
const isPrivilegedEventUser = (event, user) => {
  if (!user || user.isVerified === false) return false;
  if (user.role === "admin") return true;
  if (!event) return false;

  if (
    event.organizer &&
    event.organizer.toString() === user._id.toString()
  ) {
    return true;
  }

  if (
    Array.isArray(event.judges) &&
    event.judges.some(
      (j) =>
        (j.user && j.user.toString() === user._id.toString()) ||
        (user.email &&
          j.email &&
          j.email.toLowerCase() === user.email.toLowerCase())
    )
  ) {
    return true;
  }

  return false;
};

/**
 * Validates resource-level ownership for privileged event operations.
 * System administrators are permitted across all events.
 * Organizers must match the event's organizer ID.
 */
const verifyEventOwnership = async (eventId, user) => {
  if (!eventId || !user || user.isVerified === false) return false;
  if (user.role === "admin") return true;

  try {
    const event = await Event.findById(eventId).select("organizer");
    if (!event || !event.organizer) return false;
    return event.organizer.toString() === user._id.toString();
  } catch (err) {
    return false;
  }
};

/**
 * Resolves a deduplicated list of verified user IDs matching a set of emails
 * via the User model. Unverified emails are ignored.
 */
const resolveVerifiedUserIdsFromEmails = async (emails = []) => {
  const cleanEmails = [
    ...new Set(
      (Array.isArray(emails) ? emails : [])
        .filter((e) => typeof e === "string" && e.trim().length > 0)
        .map((e) => e.trim().toLowerCase())
    ),
  ];

  if (cleanEmails.length === 0 || typeof User.find !== "function") {
    return [];
  }

  try {
    const users = await User.find({
      email: { $in: cleanEmails },
      isVerified: true,
    }).select("_id");

    if (!Array.isArray(users)) return [];
    return users
      .filter((u) => u && u._id)
      .map((u) => u._id.toString());
  } catch (err) {
    console.error("[Socket.io] resolveVerifiedUserIdsFromEmails error:", err);
    return [];
  }
};

/**
 * Resolves deduplicated account-linked User IDs affected by a Registration record.
 */
const resolveRegistrationAffectedUserIds = async (registration) => {
  if (!registration) return [];

  const ids = new Set();
  if (registration.participant) {
    ids.add(
      (registration.participant._id || registration.participant).toString()
    );
  }

  const unlinkedEmails = [];
  if (Array.isArray(registration.teamMembers)) {
    for (const member of registration.teamMembers) {
      if (!member) continue;
      if (member.user) {
        ids.add((member.user._id || member.user).toString());
      } else if (member.email) {
        unlinkedEmails.push(member.email);
      }
    }
  }

  const resolvedFromEmails = await resolveVerifiedUserIdsFromEmails(
    unlinkedEmails
  );
  for (const uid of resolvedFromEmails) {
    ids.add(uid);
  }

  return Array.from(ids);
};

/**
 * Resolves deduplicated account-linked User IDs affected by a Submission record.
 * Uses Submission.participant, linked Registration teammates, and verified User accounts.
 */
const resolveSubmissionAffectedUserIds = async (submission) => {
  if (!submission) return [];

  const ids = new Set();
  const eventId = submission.event?._id || submission.event;

  if (submission.participant) {
    ids.add((submission.participant._id || submission.participant).toString());
  }

  const teamEmails = [];
  if (Array.isArray(submission.teamMembers)) {
    for (const tm of submission.teamMembers) {
      if (tm && tm.user) {
        ids.add((tm.user._id || tm.user).toString());
      } else if (tm && tm.email) {
        teamEmails.push(tm.email.toLowerCase());
      }
    }
  }

  // Cross-reference linked Registration record if present to pick up linked member.user IDs
  if (eventId && typeof Registration.findOne === "function") {
    try {
      const regOrClauses = [];
      if (submission.participant) {
        regOrClauses.push({
          participant: submission.participant._id || submission.participant,
        });
      }
      if (teamEmails.length > 0) {
        regOrClauses.push({ "teamMembers.email": { $in: teamEmails } });
      }
      if (regOrClauses.length > 0) {
        const reg = await Registration.findOne({
          event: eventId,
          $or: regOrClauses,
        });
        if (reg && Array.isArray(reg.teamMembers)) {
          for (const tm of reg.teamMembers) {
            if (tm && tm.user) {
              ids.add((tm.user._id || tm.user).toString());
            } else if (tm && tm.email) {
              teamEmails.push(tm.email.toLowerCase());
            }
          }
        }
      }
    } catch (err) {
      console.error("[Socket.io] Registration lookup in resolveSubmissionAffectedUserIds:", err);
    }
  }

  const resolvedFromEmails = await resolveVerifiedUserIdsFromEmails(teamEmails);
  for (const uid of resolvedFromEmails) {
    ids.add(uid);
  }

  return Array.from(ids);
};

/**
 * Validates whether a user (or guest) is authorized to access an event room
 * and determines their eligible announcement delivery audience tiers.
 * - Draft events: strictly restricted to organizers and administrators.
 * - Cancelled events: blocked for public guests and unregistered viewers;
 *   organizers, admins, assigned judges, and confirmed attendees retain read access.
 * - Private events: strictly require authorization (admin, organizer, judge, or confirmed attendee).
 * - Public events (published/ongoing/completed): public guests and viewers have read-only access.
 */
const verifyEventAccess = async (eventId, user) => {
  if (!eventId) {
    return { allowed: false, reason: "Event ID is required." };
  }

  // Do not treat unverified user objects as authenticated identities
  const authUser = user && user.isVerified !== false ? user : null;

  try {
    const event = await Event.findById(eventId).select(
      "_id organizer visibility status judges"
    );

    if (!event) {
      return { allowed: false, reason: "Event not found." };
    }

    // Status Rule: Draft events can only be viewed by organizer or admin
    if (event.status === "draft") {
      if (
        authUser &&
        (authUser.role === "admin" ||
          (event.organizer &&
            event.organizer.toString() === authUser._id.toString()))
      ) {
        return {
          allowed: true,
          role: authUser.role === "admin" ? "admin" : "organizer",
          event,
          audiences: ["all", "registered", "shortlisted"],
        };
      }
      return { allowed: false, reason: "Draft events are not accessible." };
    }

    // Status Rule: Cancelled events are blocked for public guests and unregistered viewers
    if (event.status === "cancelled") {
      if (!authUser) {
        return {
          allowed: false,
          reason: "Cancelled events are not accessible to public guests.",
        };
      }

      if (authUser.role === "admin") {
        return {
          allowed: true,
          role: "admin",
          event,
          audiences: ["all", "registered", "shortlisted"],
        };
      }

      if (
        event.organizer &&
        event.organizer.toString() === authUser._id.toString()
      ) {
        return {
          allowed: true,
          role: "organizer",
          event,
          audiences: ["all", "registered", "shortlisted"],
        };
      }

      if (
        Array.isArray(event.judges) &&
        event.judges.some(
          (j) =>
            (j.user && j.user.toString() === authUser._id.toString()) ||
            (authUser.email &&
              j.email &&
              j.email.toLowerCase() === authUser.email.toLowerCase())
        )
      ) {
        return {
          allowed: true,
          role: "judge",
          event,
          audiences: ["all", "registered", "shortlisted"],
        };
      }

      // Only confirmed active registrations (not self-cancelled) retain read access for cancelled notice
      const registration = await Registration.findOne({
        event: event._id,
        $or: [
          { participant: authUser._id },
          { "teamMembers.user": authUser._id },
          ...(authUser.email
            ? [{ "teamMembers.email": authUser.email.toLowerCase() }]
            : []),
        ],
        status: "registered",
      });

      if (registration) {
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

        return {
          allowed: true,
          role: "participant",
          event,
          registration,
          isShortlisted: !!shortlisted,
          audiences: shortlisted
            ? ["all", "registered", "shortlisted"]
            : ["all", "registered"],
        };
      }

      return {
        allowed: false,
        reason:
          "Forbidden: Cancelled events are only accessible to organizers and confirmed attendees.",
      };
    }

    // System administrator access
    if (authUser && authUser.role === "admin") {
      return {
        allowed: true,
        role: "admin",
        event,
        audiences: ["all", "registered", "shortlisted"],
      };
    }

    // Event organizer access
    if (
      authUser &&
      event.organizer &&
      event.organizer.toString() === authUser._id.toString()
    ) {
      return {
        allowed: true,
        role: "organizer",
        event,
        audiences: ["all", "registered", "shortlisted"],
      };
    }

    // Assigned judge panel access
    if (
      authUser &&
      Array.isArray(event.judges) &&
      event.judges.some(
        (j) =>
          (j.user && j.user.toString() === authUser._id.toString()) ||
          (authUser.email &&
            j.email &&
            j.email.toLowerCase() === authUser.email.toLowerCase())
      )
    ) {
      return {
        allowed: true,
        role: "judge",
        event,
        audiences: ["all", "registered", "shortlisted"],
      };
    }

    // Registered participant access
    if (authUser) {
      const registration = await Registration.findOne({
        event: event._id,
        $or: [
          { participant: authUser._id },
          { "teamMembers.user": authUser._id },
          ...(authUser.email
            ? [{ "teamMembers.email": authUser.email.toLowerCase() }]
            : []),
        ],
        status: "registered",
      });

      if (registration) {
        // Check if participant is shortlisted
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

        const audiences = shortlisted
          ? ["all", "registered", "shortlisted"]
          : ["all", "registered"];

        return {
          allowed: true,
          role: "participant",
          event,
          registration,
          isShortlisted: !!shortlisted,
          audiences,
        };
      }
    }

    // Public event access (published/ongoing/completed): read-only live timer & public announcements
    if (event.visibility === "public") {
      return {
        allowed: true,
        role: authUser ? "viewer" : "guest",
        event,
        isPublicView: true,
        audiences: ["all"],
      };
    }

    // Private event and user is not registered / authorized
    return {
      allowed: false,
      reason: authUser
        ? "Forbidden: You are not registered for this private event."
        : "Unauthorized: Authentication required to access private events.",
    };
  } catch (err) {
    console.error("[Socket.io] verifyEventAccess error:", err);
    return { allowed: false, reason: "Internal error checking event access." };
  }
};

/**
 * Validates whether a user is authorized to join/participate in a community channel.
 * Community channels are interactive spaces that require an authenticated, verified user.
 * Access requires:
 * 1. Valid populated associated Event (fails safely if missing/deleted).
 * 2. Draft check enforced before any member shortcuts (organizer & admin only).
 * 3. Cancelled check enforced (organizer & admin only for community space).
 * 4. Admin, event organizer, or assigned judge access preserved.
 * 5. Active, confirmed registration required for all participants.
 *    (Stale community membership records cannot bypass cancelled/waitlisted registration).
 */
const verifyCommunityChannelAccess = async (communityId, channelId, user) => {
  if (!user || user.isVerified === false) {
    return {
      allowed: false,
      status: 401,
      reason:
        "Unauthorized: Verified authentication required to access community channels.",
    };
  }

  if (!communityId || !channelId) {
    return {
      allowed: false,
      status: 400,
      reason: "Both communityId and channelId are required.",
    };
  }

  try {
    const community = await Community.findById(communityId).populate(
      "event",
      "organizer visibility status judges"
    );

    if (!community) {
      return { allowed: false, status: 404, reason: "Community not found." };
    }

    // 0. Guard against orphan community with missing/deleted Event
    if (!community.event || !community.event._id) {
      return {
        allowed: false,
        status: 404,
        reason: "Associated event for this community was not found.",
      };
    }

    // 1. Status Check: Draft events restricted strictly to organizer and administrator
    // MUST be enforced before any membership shortcuts
    if (community.event.status === "draft") {
      const isOrganizer =
        community.event.organizer &&
        community.event.organizer.toString() === user._id.toString();
      const isAdmin = user.role === "admin";
      if (!isOrganizer && !isAdmin) {
        return {
          allowed: false,
          status: 403,
          reason: "Forbidden: Draft events are not accessible.",
        };
      }
    }

    // 2. Status Check: Cancelled event community channels restricted to administrative review
    if (community.event.status === "cancelled") {
      const isOrganizer =
        community.event.organizer &&
        community.event.organizer.toString() === user._id.toString();
      const isAdmin = user.role === "admin";
      if (!isOrganizer && !isAdmin) {
        return {
          allowed: false,
          status: 403,
          reason: "Forbidden: This event has been cancelled.",
        };
      }
    }

    // Verify channel exists in this community
    const channelExists =
      community.channels &&
      community.channels.some((c) => c.id === channelId);

    if (!channelExists) {
      return {
        allowed: false,
        status: 404,
        reason: "Channel not found in this community.",
      };
    }

    // 3. Admin override
    if (user.role === "admin") {
      return { allowed: true, community, channelId, role: "admin" };
    }

    // 4. Event organizer override
    if (
      community.event.organizer &&
      community.event.organizer.toString() === user._id.toString()
    ) {
      return { allowed: true, community, channelId, role: "organizer" };
    }

    // 5. Assigned judge panel override
    const isJudge =
      Array.isArray(community.event.judges) &&
      community.event.judges.some(
        (j) =>
          (j.user && j.user.toString() === user._id.toString()) ||
          (user.email &&
            j.email &&
            j.email.toLowerCase() === user.email.toLowerCase())
      );

    if (isJudge) {
      return { allowed: true, community, channelId, role: "moderator" };
    }

    // 6. Active Registration Check: Even if an existing community membership record
    // exists, active confirmed registration is strictly required. Stale membership
    // cannot bypass cancelled or waitlisted registrations.
    const activeRegistration = await Registration.findOne({
      event: community.event._id,
      $or: [
        { participant: user._id },
        { "teamMembers.user": user._id },
        ...(user.email
          ? [{ "teamMembers.email": user.email.toLowerCase() }]
          : []),
      ],
      status: "registered",
    });

    if (!activeRegistration) {
      return {
        allowed: false,
        status: 403,
        reason:
          "Forbidden: Active confirmed registration is required. Stale or cancelled registrations cannot access community channels.",
      };
    }

    // User is confirmed registered: ensure recorded in members list
    const isMember =
      community.members &&
      community.members.some(
        (m) => m.user && m.user.toString() === user._id.toString()
      );

    if (!isMember) {
      community.members.push({
        user: user._id,
        role: "member",
        joinedAt: new Date(),
      });
      await community.save();
    }

    return { allowed: true, community, channelId, role: "member" };
  } catch (err) {
    console.error("[Socket.io] verifyCommunityChannelAccess error:", err);
    return {
      allowed: false,
      status: 500,
      reason: "Internal error checking community channel access.",
    };
  }
};

/**
 * Helper to clear a socket from community channel rooms and metadata for a Community.
 */
const leaveSocketCommunityRooms = async (socket, community) => {
  if (!socket || !community) return false;
  const commId = community._id.toString();
  let removed = socket.rooms.has(`community_${commId}`);
  await socket.leave(`community_${commId}`);

  if (Array.isArray(community.channels)) {
    for (const ch of community.channels) {
      const rName = `channel_${commId}_${ch.id}`;
      if (socket.rooms.has(rName) || socket.authorizedChannels?.has(rName)) {
        removed = true;
      }
      await socket.leave(rName);
      socket.authorizedChannels?.delete(rName);
      socket.authorizedChannelMeta?.delete(rName);
    }
  }
  return removed;
};

/**
 * Real-time socket revocation: Removes target user(s)' active sockets from
 * restricted event and community rooms upon cancellation or loss of eligibility.
 * Preserves public event-view rooms on active public events.
 */
const revokeRegistrationAccess = async (eventId, userIdOrIds) => {
  if (!io || !eventId || !userIdOrIds) return;

  const rawList = Array.isArray(userIdOrIds)
    ? userIdOrIds
    : userIdOrIds instanceof Set
    ? Array.from(userIdOrIds)
    : [userIdOrIds];

  const targetUserIds = new Set(
    rawList.filter(Boolean).map((id) => (id._id || id).toString())
  );

  if (targetUserIds.size === 0) return;

  try {
    const sEventId = eventId.toString();

    const [event, community] = await Promise.all([
      Event.findById(sEventId).select("visibility status").catch(() => null),
      Community.findOne({ event: sEventId })
        .select("_id channels")
        .catch(() => null),
    ]);

    const keepPublicView =
      event &&
      event.visibility === "public" &&
      event.status !== "draft" &&
      event.status !== "cancelled";

    const sockets = await fetchSocketsForUsers(targetUserIds);
    for (const socket of sockets) {
      const socketUser = getSocketUser(socket);
      if (!socketUser || !socketUser._id || socketUser.isVerified === false) {
        continue;
      }

      const sUserId = socketUser._id.toString();
      if (!targetUserIds.has(sUserId)) continue;

      const commId = community ? community._id.toString() : null;
      const wasSubscribed =
        socket.subscribedEvents?.has(sEventId) ||
        socket.rooms.has(`event_${sEventId}`) ||
        socket.rooms.has(`event_${sEventId}_registered`) ||
        socket.rooms.has(`event_${sEventId}_shortlisted`) ||
        (commId && socket.rooms.has(`community_${commId}`));

      // Leave privileged audience tiers
      await socket.leave(`event_${sEventId}_registered`);
      await socket.leave(`event_${sEventId}_shortlisted`);

      // Only remove base/public event view rooms if event is private, draft, cancelled, or deleted
      if (!keepPublicView) {
        await socket.leave(`event_${sEventId}`);
        await socket.leave(`event_${sEventId}_public`);
        socket.subscribedEvents?.delete(sEventId);
      }

      const removedComm = await leaveSocketCommunityRooms(socket, community);

      if (wasSubscribed || removedComm) {
        socket.emit("access_revoked", {
          eventId: sEventId,
          reason: "registration_revoked",
        });

        console.log(
          `[Socket.io] Revoked registration access for socket ${socket.id} (User: ${sUserId}) on event ${sEventId}`
        );
      }
    }
  } catch (err) {
    console.error("[Socket.io] revokeRegistrationAccess error:", err);
  }
};

/**
 * Resolves all eligible affected team/participant user IDs for a cancelled Registration
 * and revokes their restricted socket subscriptions, while preserving users who remain
 * eligible via staff role or another active confirmed registration.
 */
const revokeRegistrationAccessForRecord = async (registration) => {
  if (!io || !registration || !registration.event) return;

  try {
    const eventId = (registration.event._id || registration.event).toString();
    const candidateIds = await resolveRegistrationAffectedUserIds(registration);
    if (candidateIds.length === 0) return;

    const event = await Event.findById(eventId)
      .select("organizer judges")
      .catch(() => null);

    const eligibleToRevoke = [];
    for (const uid of candidateIds) {
      let preserve = false;

      // Check connected socket user if available for staff/role preservation
      for (const socket of await fetchSocketsForUsers([uid])) {
        const connectedUser = getSocketUser(socket);
        if (
          connectedUser &&
          connectedUser._id &&
          connectedUser._id.toString() === uid &&
          isPrivilegedEventUser(event, connectedUser)
        ) {
          preserve = true;
          break;
        }
      }

      let dbUser = null;
      if (typeof User.findById === "function") {
        dbUser = await User.findById(uid)
          .select("_id role email isVerified")
          .catch(() => null);
        if (isPrivilegedEventUser(event, dbUser)) {
          preserve = true;
        }
      }

      // Check if user still holds another active confirmed registration for this event
      if (!preserve && typeof Registration.findOne === "function") {
        const regQuery = {
          event: eventId,
          status: "registered",
          $or: [
            { participant: uid },
            { "teamMembers.user": uid },
            ...(dbUser?.email && dbUser.isVerified !== false
              ? [{ "teamMembers.email": dbUser.email.toLowerCase() }]
              : []),
          ],
        };
        if (registration._id) {
          regQuery._id = { $ne: registration._id };
        }
        const otherActive = await Registration.findOne(regQuery).catch(
          () => null
        );
        if (otherActive && (!registration._id || otherActive._id?.toString() !== registration._id?.toString())) {
          preserve = true;
        }
      }

      if (!preserve) {
        eligibleToRevoke.push(uid);
      }
    }

    if (eligibleToRevoke.length > 0) {
      await revokeRegistrationAccess(eventId, eligibleToRevoke);
    }
  } catch (err) {
    console.error("[Socket.io] revokeRegistrationAccessForRecord error:", err);
  }
};

/**
 * Real-time socket revocation: Removes target user(s)' active sockets from
 * shortlisted announcement rooms upon removal or rejection from a shortlist.
 * Preserves public and registered rooms.
 */
const revokeShortlistAccess = async (eventId, userIdOrIds) => {
  if (!io || !eventId || !userIdOrIds) return;

  const rawList = Array.isArray(userIdOrIds)
    ? userIdOrIds
    : userIdOrIds instanceof Set
    ? Array.from(userIdOrIds)
    : [userIdOrIds];

  const targetUserIds = new Set(
    rawList.filter(Boolean).map((id) => (id._id || id).toString())
  );

  if (targetUserIds.size === 0) return;

  try {
    const sEventId = eventId.toString();

    const sockets = await fetchSocketsForUsers(targetUserIds);
    for (const socket of sockets) {
      const socketUser = getSocketUser(socket);
      if (!socketUser || !socketUser._id || socketUser.isVerified === false) {
        continue;
      }

      const sUserId = socketUser._id.toString();
      if (!targetUserIds.has(sUserId)) continue;

      if (
        socket.rooms.has(`event_${sEventId}_shortlisted`) ||
        socket.subscribedEvents?.has(sEventId)
      ) {
        await socket.leave(`event_${sEventId}_shortlisted`);
        socket.emit("access_revoked", {
          eventId: sEventId,
          reason: "shortlist_revoked",
        });

        console.log(
          `[Socket.io] Revoked shortlist access for socket ${socket.id} (User: ${sUserId}) on event ${sEventId}`
        );
      }
    }
  } catch (err) {
    console.error("[Socket.io] revokeShortlistAccess error:", err);
  }
};

/**
 * Resolves all affected team/participant user IDs for a Submission losing
 * shortlisted status and revokes their shortlisted room subscriptions,
 * preserving staff and users still shortlisted through another submission.
 */
const revokeShortlistAccessForRecord = async (submission) => {
  if (!io || !submission || !submission.event) return;

  try {
    const eventId = (submission.event._id || submission.event).toString();
    const candidateIds = await resolveSubmissionAffectedUserIds(submission);
    if (candidateIds.length === 0) return;

    const event = await Event.findById(eventId)
      .select("organizer judges")
      .catch(() => null);

    const eligibleToRevoke = [];
    for (const uid of candidateIds) {
      let preserve = false;

      let dbUser = null;
      if (typeof User.findById === "function") {
        dbUser = await User.findById(uid)
          .select("_id role email isVerified")
          .catch(() => null);
        if (isPrivilegedEventUser(event, dbUser)) {
          preserve = true;
        }
      }

      if (!preserve && typeof Submission.findOne === "function") {
        const subQuery = {
          event: eventId,
          $and: [
            {
              $or: [
                { participant: uid },
                ...(dbUser?.email && dbUser.isVerified !== false
                  ? [{ "teamMembers.email": dbUser.email.toLowerCase() }]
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
        };
        if (submission._id) {
          subQuery._id = { $ne: submission._id };
        }
        const otherShortlisted = await Submission.findOne(subQuery).catch(
          () => null
        );
        if (
          otherShortlisted &&
          (!submission._id ||
            otherShortlisted._id?.toString() !== submission._id?.toString())
        ) {
          preserve = true;
        }
      }

      if (!preserve) {
        eligibleToRevoke.push(uid);
      }
    }

    if (eligibleToRevoke.length > 0) {
      await revokeShortlistAccess(eventId, eligibleToRevoke);
    }
  } catch (err) {
    console.error("[Socket.io] revokeShortlistAccessForRecord error:", err);
  }
};

/**
 * Re-evaluates all currently connected sockets for an event after event status,
 * visibility, judge list, or existence changes, and revokes any rooms or channels
 * that are no longer authorized.
 */
const reconcileEventSockets = async (eventId) => {
  if (!io || !eventId) return;

  try {
    const sEventId = eventId.toString();
    const [event, community] = await Promise.all([
      Event.findById(sEventId)
        .select("_id organizer visibility status judges")
        .catch(() => null),
      Community.findOne({ event: sEventId })
        .select("_id channels")
        .catch(() => null),
    ]);

    const commId = community ? community._id.toString() : null;

    const subscribedRooms = ["event_" + sEventId];
    if (commId) subscribedRooms.push("community_" + commId);
    const sockets = await io.in(subscribedRooms).fetchSockets();

    for (const socket of sockets) {
      const hasEventSub =
        socket.subscribedEvents?.has(sEventId) ||
        socket.rooms.has(`event_${sEventId}`) ||
        socket.rooms.has(`event_${sEventId}_public`) ||
        socket.rooms.has(`event_${sEventId}_registered`) ||
        socket.rooms.has(`event_${sEventId}_shortlisted`);

      const hasCommSub =
        commId &&
        (socket.rooms.has(`community_${commId}`) ||
          Array.from(socket.rooms || []).some((r) =>
            r.startsWith(`channel_${commId}_`)
          ));

      if (!hasEventSub && !hasCommSub) continue;

      let revoked = false;
      let revokeReason = "event_access_revoked";

      if (hasEventSub) {
        if (!event) {
          await socket.leave(`event_${sEventId}`);
          await socket.leave(`event_${sEventId}_public`);
          await socket.leave(`event_${sEventId}_registered`);
          await socket.leave(`event_${sEventId}_shortlisted`);
          socket.subscribedEvents?.delete(sEventId);
          revoked = true;
        } else {
          const access = await verifyEventAccess(sEventId, getSocketUser(socket));
          if (!access.allowed) {
            await socket.leave(`event_${sEventId}`);
            await socket.leave(`event_${sEventId}_public`);
            await socket.leave(`event_${sEventId}_registered`);
            await socket.leave(`event_${sEventId}_shortlisted`);
            socket.subscribedEvents?.delete(sEventId);
            revoked = true;
          } else {
            const allowedAudiences = access.audiences || [];
            if (
              !allowedAudiences.includes("all") &&
              socket.rooms.has(`event_${sEventId}_public`)
            ) {
              await socket.leave(`event_${sEventId}_public`);
              revoked = true;
            }
            if (
              !allowedAudiences.includes("registered") &&
              socket.rooms.has(`event_${sEventId}_registered`)
            ) {
              await socket.leave(`event_${sEventId}_registered`);
              revoked = true;
            }
            if (
              !allowedAudiences.includes("shortlisted") &&
              socket.rooms.has(`event_${sEventId}_shortlisted`)
            ) {
              await socket.leave(`event_${sEventId}_shortlisted`);
              revoked = true;
            }
          }
        }
      }

      if (hasCommSub && community) {
        const firstCh =
          (community.channels && community.channels[0]?.id) || "general";
        if (!event) {
          if (await leaveSocketCommunityRooms(socket, community)) {
            revoked = true;
            revokeReason = "community_access_revoked";
          }
        } else {
          const chAccess = await verifyCommunityChannelAccess(
            commId,
            firstCh,
            getSocketUser(socket)
          );
          if (!chAccess.allowed) {
            if (await leaveSocketCommunityRooms(socket, community)) {
              revoked = true;
              revokeReason = "community_access_revoked";
            }
          }
        }
      }

      if (revoked) {
        socket.emit("access_revoked", {
          eventId: sEventId,
          reason: revokeReason,
        });
      }
    }
  } catch (err) {
    console.error("[Socket.io] reconcileEventSockets error:", err);
  }
};

const initSocket = (httpServer) => {
  const clientUrl =
    process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173";

  io = new Server(httpServer, {
    cors: {
      origin: clientUrl,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });

  const redisUrl = process.env.REDIS_URL?.trim();
  io.redisReady = redisUrl ? configureRedisAdapter(io, redisUrl) : Promise.resolve(false);
  if (!redisUrl && process.env.NODE_ENV === "production") {
    console.warn("[Socket.io] REDIS_URL is not configured; real-time rooms remain process-local.");
  }

  // Authentication Middleware for incoming socket connections
  io.use(async (socket, next) => {
    try {
      const rawToken =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization;

      // Check if client explicitly requests unauthenticated guest connection
      if (
        !rawToken ||
        rawToken === "guest" ||
        rawToken === "null" ||
        rawToken === "undefined"
      ) {
        socket.user = null;
        socket.isGuest = true;
        return next();
      }

      const token =
        typeof rawToken === "string" && rawToken.startsWith("Bearer ")
          ? rawToken.slice(7).trim()
          : String(rawToken).trim();

      if (!token || token === "null" || token === "undefined") {
        socket.user = null;
        socket.isGuest = true;
        return next();
      }

      // If a non-empty token was provided, it MUST be valid. Do not silently downgrade invalid tokens to guests.
      if (!process.env.JWT_SECRET) {
        return next(
          new Error("Authentication error: Server JWT secret is not configured")
        );
      }

      let decoded;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch (tokenErr) {
        return next(
          new Error("Authentication error: Invalid or expired token")
        );
      }

      if (!decoded || !decoded.id) {
        return next(
          new Error("Authentication error: Malformed token payload")
        );
      }

      const user = await User.findById(decoded.id).select(
        "_id role name email isVerified"
      );

      if (!user) {
        return next(
          new Error(
            "Authentication error: User belonging to this token no longer exists"
          )
        );
      }

      if (!user.isVerified) {
        return next(
          new Error("Authentication error: Account is not verified")
        );
      }

      socket.user = user;
      socket.data.user = serializeSocketUser(user);
      socket.isGuest = false;
      next();
    } catch (err) {
      return next(
        new Error("Authentication error: Unexpected error during handshake")
      );
    }
  });

  io.on("connection", (socket) => {
    // Register a private room so any replica can locate this verified user socket.
    socket.userRoomReady = socket.data.user?._id
      ? Promise.resolve(socket.join(userRoom(socket.data.user._id)))
      : Promise.resolve();
    socket.userRoomReady.catch((error) => {
      console.error("[Socket.io] Failed to register private user room:", error);
      socket.disconnect(true);
    });

    // Track authorized subscriptions per socket instance for state binding and cleanup
    socket.authorizedChannels = new Set();
    socket.authorizedChannelMeta = new Map();
    socket.subscribedEvents = new Set();
    socket.presenceRooms = new Set();

    const memberPresenceId = socket.user?._id
      ? `user:${socket.user._id.toString()}:${socket.id}`
      : `guest:${socket.id}`;

    const trackPresenceJoin = async (roomName) => {
      try {
        socket.presenceRooms.add(roomName);
        const activeCount = await presenceTracker.markPresent(
          roomName,
          memberPresenceId
        );
        io.to(roomName).emit("room_presence", {
          room: roomName,
          activeCount,
        });
      } catch (presenceErr) {
        console.error("[Socket.io] Presence join error:", presenceErr.message);
      }
    };

    const trackPresenceLeave = async (roomName) => {
      try {
        socket.presenceRooms.delete(roomName);
        const activeCount = await presenceTracker.removePresent(
          roomName,
          memberPresenceId
        );
        io.to(roomName).emit("room_presence", {
          room: roomName,
          activeCount,
        });
      } catch (presenceErr) {
        console.error("[Socket.io] Presence leave error:", presenceErr.message);
      }
    };

    const checkRateLimit = (eventName, callback) => {
      const actorKey = `${socket.user?._id?.toString() || socket.id}:${eventName}`;
      const decision = socketRateLimiter.consume(actorKey);
      if (!decision.allowed) {
        const payload = {
          code: "RATE_LIMITED",
          error: "Rate limit exceeded for socket event.",
          retryAfterMs: decision.retryAfterMs,
        };
        socket.emit("socket_error", payload);
        if (typeof callback === "function") callback(payload);
        return false;
      }
      return true;
    };

    console.log(
      `[Socket.io] Client connected: ${socket.id} (Authenticated: ${!!socket.user}, Role: ${socket.user?.role || "guest"})`
    );

    // Join Event Room (Subscribes to live timer and audience-separated announcement tiers)
    socket.on("join_event", async (data, callback) => {
      try {
        await socket.userRoomReady;
        const eventId =
          typeof data === "object" && data !== null ? data.eventId : data;

        if (!eventId || typeof eventId !== "string" || eventId.length > 64) {
          const errMsg = "Invalid event ID provided.";
          socket.emit("socket_error", { message: errMsg });
          if (typeof callback === "function") callback({ error: errMsg });
          return;
        }

        const access = await verifyEventAccess(eventId, socket.user);
        if (!access.allowed) {
          const errMsg = access.reason || "Unauthorized to join this event.";
          socket.emit("socket_error", { message: errMsg });
          if (typeof callback === "function") callback({ error: errMsg });
          return;
        }

        // Always join general event room for live timers & public broadcasts
        socket.join(`event_${eventId}`);
        socket.subscribedEvents.add(eventId);
        await trackPresenceJoin(`event_${eventId}`);

        // Audience-separated rooms: public, registered, shortlisted
        const audiences = access.audiences || ["all"];
        if (audiences.includes("all")) {
          socket.join(`event_${eventId}_public`);
        }
        if (audiences.includes("registered")) {
          socket.join(`event_${eventId}_registered`);
        }
        if (audiences.includes("shortlisted")) {
          socket.join(`event_${eventId}_shortlisted`);
        }

        console.log(
          `[Socket.io] Socket ${socket.id} joined event_${eventId} (Audiences: ${audiences.join(",")})`
        );

        if (typeof callback === "function") {
          callback({
            success: true,
            eventId,
            role: access.role,
            audiences,
          });
        }
      } catch (err) {
        console.error("[Socket.io] join_event error:", err);
        socket.emit("socket_error", {
          message: "Internal server error joining event room.",
        });
        if (typeof callback === "function") {
          callback({ error: "Internal server error" });
        }
      }
    });

    socket.on("leave_event", (data) => {
      const eventId =
        typeof data === "object" && data !== null ? data.eventId : data;
      if (eventId && typeof eventId === "string" && eventId.length <= 64) {
        socket.leave(`event_${eventId}`);
        socket.leave(`event_${eventId}_public`);
        socket.leave(`event_${eventId}_registered`);
        socket.leave(`event_${eventId}_shortlisted`);
        socket.subscribedEvents.delete(eventId);
        trackPresenceLeave(`event_${eventId}`);
      }
    });

    // Join Community Channel Room (for live chat & polls)
    socket.on("join_channel", async (data, callback) => {
      try {
        await socket.userRoomReady;
        let communityId = null;
        let channelId = null;

        if (typeof data === "object" && data !== null) {
          communityId = data.communityId;
          channelId = data.channelId;
        } else if (typeof data === "string") {
          // Fallback parsing for legacy "communityId_channelId" format
          const underscoreIdx = data.indexOf("_");
          if (underscoreIdx > 0) {
            communityId = data.slice(0, underscoreIdx);
            channelId = data.slice(underscoreIdx + 1);
          } else {
            channelId = data;
          }
        }

        if (!communityId || !channelId) {
          const errMsg =
            "Both communityId and channelId are required to join channel.";
          socket.emit("socket_error", { message: errMsg });
          if (typeof callback === "function") callback({ error: errMsg });
          return;
        }

        const access = await verifyCommunityChannelAccess(
          communityId,
          channelId,
          socket.user
        );

        if (!access.allowed) {
          const errMsg = access.reason || "Unauthorized to join channel.";
          socket.emit("socket_error", { message: errMsg });
          if (typeof callback === "function") callback({ error: errMsg });
          return;
        }

        const roomName = `channel_${communityId}_${channelId}`;
        socket.join(roomName);
        socket.join(`community_${communityId}`);

        // Bind verified channel room to socket authorization state
        socket.authorizedChannels.add(roomName);
        socket.authorizedChannelMeta.set(roomName, { communityId, channelId });
        await trackPresenceJoin(roomName);

        console.log(
          `[Socket.io] Socket ${socket.id} (${socket.user?.name}) joined ${roomName}`
        );

        if (typeof callback === "function") {
          callback({ success: true, communityId, channelId, room: roomName });
        }
      } catch (err) {
        console.error("[Socket.io] join_channel error:", err);
        socket.emit("socket_error", {
          message: "Internal server error joining channel.",
        });
        if (typeof callback === "function") {
          callback({ error: "Internal server error" });
        }
      }
    });

    socket.on("leave_channel", (data) => {
      let communityId = null;
      let channelId = null;

      if (typeof data === "object" && data !== null) {
        communityId = data.communityId;
        channelId = data.channelId;
      } else if (typeof data === "string") {
        const underscoreIdx = data.indexOf("_");
        if (underscoreIdx > 0) {
          communityId = data.slice(0, underscoreIdx);
          channelId = data.slice(underscoreIdx + 1);
        } else {
          channelId = data;
        }
      }

      if (communityId && channelId) {
        const roomName = `channel_${communityId}_${channelId}`;
        socket.leave(roomName);
        socket.authorizedChannels.delete(roomName);
        socket.authorizedChannelMeta.delete(roomName);
        trackPresenceLeave(roomName);
      }
    });

    // Presence heartbeat keeps distributed Redis TTL fresh for active rooms
    socket.on("presence_heartbeat", async (_data, callback) => {
      try {
        for (const roomName of socket.presenceRooms) {
          await presenceTracker.markPresent(roomName, memberPresenceId);
        }
        if (typeof callback === "function") {
          callback({ success: true, rooms: socket.presenceRooms.size });
        }
      } catch (err) {
        if (typeof callback === "function") {
          callback({ error: "Presence heartbeat failed" });
        }
      }
    });

    // Ack-based missed-message replay on reconnect for authorized community channels
    socket.on("replay_missed_messages", async (data, callback) => {
      if (!checkRateLimit("replay_missed_messages", callback)) return;
      try {
        const communityId = data?.communityId;
        const channelId = data?.channelId || "general";
        if (!communityId || !channelId) {
          const errPayload = { error: "communityId and channelId are required." };
          if (typeof callback === "function") callback(errPayload);
          return;
        }

        const access = await verifyCommunityChannelAccess(
          communityId,
          channelId,
          socket.user
        );
        if (!access.allowed) {
          const errPayload = { error: access.reason || "Unauthorized to replay messages." };
          if (typeof callback === "function") callback(errPayload);
          return;
        }

        const replay = await fetchMissedMessages({
          MessageModel: Message,
          communityId,
          channelId,
          sinceTimestamp: data?.sinceTimestamp,
          sinceId: data?.sinceId,
          limit: data?.limit,
        });

        if (typeof callback === "function") {
          callback({ success: true, ...replay });
        }
      } catch (err) {
        console.error("[Socket.io] replay_missed_messages error:", err);
        if (typeof callback === "function") {
          callback({ error: "Failed to replay missed messages." });
        }
      }
    });

    // Real-Time Typing Indicators (Re-verifies active channel authorization & binds server identity)
    socket.on("typing", async (data) => {
      if (!socket.user || socket.isGuest) return;
      if (!data || typeof data !== "object") return;
      if (!checkRateLimit("typing")) return;

      const rawChannelId =
        typeof data.channelId === "string" ? data.channelId.trim() : "";
      if (!rawChannelId || rawChannelId.length > 128) return;

      const targetRoom = rawChannelId.startsWith("channel_")
        ? rawChannelId
        : `channel_${rawChannelId}`;

      // Server-side verification: user must have joined the channel
      if (
        !socket.authorizedChannels ||
        !socket.authorizedChannels.has(targetRoom)
      ) {
        return socket.emit("socket_error", {
          message:
            "Forbidden: You cannot emit typing indicators to a channel you have not joined.",
        });
      }

      // Live re-verification: do not assume join-time check permanently proves eligibility
      const meta = socket.authorizedChannelMeta?.get(targetRoom);
      if (meta) {
        const currentAccess = await verifyCommunityChannelAccess(
          meta.communityId,
          meta.channelId,
          socket.user
        );
        if (!currentAccess.allowed) {
          socket.leave(targetRoom);
          socket.authorizedChannels.delete(targetRoom);
          socket.authorizedChannelMeta.delete(targetRoom);
          return socket.emit("socket_error", {
            message:
              currentAccess.reason ||
              "Forbidden: Your access to this community channel has been revoked.",
          });
        }
      }

      // Broadcast to channel room using authenticated server-side identity
      socket.to(targetRoom).emit("user_typing", {
        channelId: rawChannelId,
        user: {
          _id: socket.user._id,
          name: socket.user.name,
        },
      });
    });

    socket.on("stop_typing", async (data) => {
      if (!socket.user || socket.isGuest) return;
      if (!data || typeof data !== "object") return;

      const rawChannelId =
        typeof data.channelId === "string" ? data.channelId.trim() : "";
      if (!rawChannelId || rawChannelId.length > 128) return;

      const targetRoom = rawChannelId.startsWith("channel_")
        ? rawChannelId
        : `channel_${rawChannelId}`;

      if (
        !socket.authorizedChannels ||
        !socket.authorizedChannels.has(targetRoom)
      ) {
        return;
      }

      const meta = socket.authorizedChannelMeta?.get(targetRoom);
      if (meta) {
        const currentAccess = await verifyCommunityChannelAccess(
          meta.communityId,
          meta.channelId,
          socket.user
        );
        if (!currentAccess.allowed) {
          socket.leave(targetRoom);
          socket.authorizedChannels.delete(targetRoom);
          socket.authorizedChannelMeta.delete(targetRoom);
          return;
        }
      }

      socket.to(targetRoom).emit("user_stop_typing", {
        channelId: rawChannelId,
        user: {
          _id: socket.user._id,
          name: socket.user.name,
        },
      });
    });

    // Live Timer Controls (Resource-level authorization: event organizer or administrator)
    socket.on("timer_control", async (data) => {
      if (!socket.user || !["organizer", "admin"].includes(socket.user.role)) {
        return socket.emit("socket_error", {
          message:
            "Unauthorized: Only event organizers or administrators can control the event timer.",
        });
      }

      if (!data?.eventId) {
        return socket.emit("socket_error", {
          message: "Event ID is required for timer control.",
        });
      }

      const isOwner = await verifyEventOwnership(data.eventId, socket.user);
      if (!isOwner) {
        return socket.emit("socket_error", {
          message:
            "Forbidden: You are not authorized to control the timer for this event.",
        });
      }

      socket.to(`event_${data.eventId}`).emit("timer_sync", data);
    });

    // Push Announcements Live (Resource-level authorization, status checks, audience separation, author spoofing prevention)
    socket.on("announcement_push", async (data, acknowledge) => {
      const reject = (error) => {
        if (typeof acknowledge === "function") acknowledge({ success: false, message: error.message });
        else socket.emit("socket_error", error);
      };
      try {
      if (!socket.user || !["organizer", "admin"].includes(socket.user.role)) {
        return reject( {
          message:
            "Unauthorized: Only event organizers or administrators can broadcast live announcements.",
        });
      }

      if (!data?.eventId) {
        return reject( {
          message: "Event ID is required for announcement broadcast.",
        });
      }

      // Audience validation: reject unsupported visibleTo values
      if (
        data.visibleTo !== undefined &&
        !["all", "registered", "shortlisted"].includes(data.visibleTo)
      ) {
        return reject( {
          message:
            "Invalid audience: visibleTo must be 'all', 'registered', or 'shortlisted'.",
        });
      }

      const isOwner = await verifyEventOwnership(data.eventId, socket.user);
      if (!isOwner) {
        return reject( {
          message:
            "Forbidden: You are not authorized to broadcast announcements for this event.",
        });
      }

      const event = await Event.findById(data.eventId).select("status");
      if (!event) {
        return reject( { message: "Event not found." });
      }

      if (event.status === "cancelled") {
        return reject( {
          message: "Cannot broadcast announcements for a cancelled event.",
        });
      }

      // Prevent author spoofing: bind author strictly to authenticated server-side socket user
      const sanitized = {
        ...data,
        author: {
          _id: socket.user._id,
          name: socket.user.name,
          role: socket.user.role,
        },
      };

      // A supplied target is never allowed to fall back to a public audience.
      if (Object.prototype.hasOwnProperty.call(data, "targetTeamId")) {
        if (typeof data.targetTeamId !== "string" || !data.targetTeamId.trim() ||
            data.targetTeamId.length > 64) {
          return reject({ message: "Invalid target registration." });
        }
        const registration = await Registration.findOne({
          _id: data.targetTeamId,
          event: data.eventId,
          status: "registered",
        }).select("participant teamMembers");
        if (!registration) {
          return reject({ message: "Target registration not found for this event." });
        }

        const ids = new Set();
        if (registration.participant) ids.add(registration.participant.toString());
        const emails = [];
        for (const member of registration.teamMembers || []) {
          if (member.status !== "accepted") continue;
          if (member.user) ids.add(member.user.toString());
          else if (member.email) emails.push(member.email);
        }
        for (const id of await resolveVerifiedUserIdsFromEmails(emails)) ids.add(id);
        if (!ids.size) return reject({ message: "No authorized team recipients." });

        const recipients = await fetchSocketsForUsers(ids);
        for (const recipient of recipients) {
          const user = getSocketUser(recipient);
          if (user?.isVerified === true) {
            // Socket IDs are private adapter rooms, including across Redis nodes.
            io.to(recipient.id).emit("announcement_live", sanitized);
          }
        }
        if (typeof acknowledge === "function") acknowledge({ success: true });
        return;
      }

      // Direct broadcast to the appropriate audience room tier
      const targetRoom =
        data.visibleTo === "registered"
          ? `event_${data.eventId}_registered`
          : data.visibleTo === "shortlisted"
          ? `event_${data.eventId}_shortlisted`
          : `event_${data.eventId}_public`;

      socket.to(targetRoom).emit("announcement_live", sanitized);
      if (typeof acknowledge === "function") acknowledge({ success: true });
      } catch (error) {
        console.error("[Socket.io] Announcement broadcast failed:", error.message);
        reject({ message: "Unable to broadcast announcement. Please try again." });
      }
    });

    socket.on("disconnect", async () => {
      // Clean up distributed presence and authorized channel subscriptions on disconnect
      if (socket.presenceRooms) {
        const rooms = Array.from(socket.presenceRooms);
        await Promise.allSettled(rooms.map((roomName) => trackPresenceLeave(roomName)));
        socket.presenceRooms.clear();
      }
      if (socket.authorizedChannels) {
        socket.authorizedChannels.clear();
      }
      if (socket.authorizedChannelMeta) {
        socket.authorizedChannelMeta.clear();
      }
      if (socket.subscribedEvents) {
        socket.subscribedEvents.clear();
      }
      console.log(`[Socket.io] Client disconnected: ${socket.id}`);
    });
  });

  return io;
};

const getIO = () => {
  return io;
};

module.exports = {
  initSocket,
  getIO,
  verifyEventOwnership,
  verifyEventAccess,
  verifyCommunityChannelAccess,
  resolveVerifiedUserIdsFromEmails,
  resolveRegistrationAffectedUserIds,
  resolveSubmissionAffectedUserIds,
  revokeRegistrationAccess,
  revokeRegistrationAccessForRecord,
  revokeShortlistAccess,
  revokeShortlistAccessForRecord,
  reconcileEventSockets,
  presenceTracker,
  socketRateLimiter,
};
