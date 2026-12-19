const Round = require("../models/Round");

function snapshot(round) {
  const { revision = 0, pausedAt = null, offsetMs = 0 } = round.timer ?? {};
  return {
    eventId: String(round.event),
    roundId: String(round._id),
    revision,
    pausedAt,
    offsetMs,
    deadline: round.submissionDeadline ?? null,
  };
}

function transition(state, action, extraMinutes, now) {
  let { pausedAt, offsetMs, revision } = state;
  switch (action) {
    case "pause":
      if (pausedAt !== null) return null;
      pausedAt = now;
      break;
    case "resume":
      if (pausedAt === null) return null;
      offsetMs += Math.max(0, now - pausedAt);
      pausedAt = null;
      break;
    case "extend":
      if (!Number.isInteger(extraMinutes) || extraMinutes < 1 || extraMinutes > 1440) return null;
      offsetMs += extraMinutes * 60000;
      break;
    case "reset":
      offsetMs = 0;
      pausedAt = null;
      break;
    default:
      return null;
  }
  return { pausedAt, offsetMs, revision: revision + 1 };
}

function registerRoundTimer(socket, verifyEventAccess, verifyEventOwnership) {
  const fail = message => socket.emit("socket_error", { message });
  const validId = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

  socket.on("timer_subscribe", async data => {
    const { eventId, roundId } = data ?? {};
    if (!validId(eventId) || !validId(roundId) || !socket.rooms.has(`event_${eventId}`)) return;
    try {
      const access = await verifyEventAccess(eventId, socket.user);
      if (!access.allowed) return;
      const filter = { _id: String(roundId), event: String(eventId), status: "active" };
      if (!["admin", "organizer", "judge"].includes(access.role)) filter.isPublic = { $ne: false };
      const round = await Round.findOne(filter);
      if (round && socket.rooms.has(`event_${eventId}`)) socket.emit("timer_sync", snapshot(round));
    } catch {
      fail("Unable to load round timer.");
    }
  });

  socket.on("timer_control", async data => {
    const { eventId, roundId, revision, action, extraMinutes } = data ?? {};
    if (!["admin", "organizer"].includes(socket.user?.role)) {
      return fail("Unauthorized: Only organizers and admins can control timers.");
    }
    if (!validId(eventId) || !(await verifyEventOwnership(eventId, socket.user))) {
      return fail("Forbidden: You are not authorized to control this timer.");
    }
    if (!validId(roundId) || !Number.isSafeInteger(revision) || revision < 0) {
      return fail("A round and current timer revision are required.");
    }
    try {
      const filter = { _id: String(roundId), event: String(eventId), status: "active" };
      const round = await Round.findOne(filter);
      if (!round || !round.submissionDeadline) return fail("No active timed round.");
      const current = snapshot(round);
      if (revision !== current.revision) return socket.emit("timer_sync", current);
      const timer = transition(current, action, extraMinutes, Date.now());
      if (!timer) return fail("Invalid timer transition.");

      // Older rounds have no timer until the first control. An expected
      // revision makes retries and concurrent updates safe across instances.
      const expected = revision === 0
        ? { $or: [{ "timer.revision": 0 }, { "timer.revision": { $exists: false } }] }
        : { "timer.revision": Number(revision) };
      const updated = await Round.findOneAndUpdate(
        { ...filter, ...expected }, { $set: { timer } }, { new: true, runValidators: true }
      );
      if (!updated) {
        const latest = await Round.findOne(filter);
        if (latest) socket.emit("timer_sync", snapshot(latest));
        else fail("Round no longer active.");
        return;
      }
      const room = `event_${eventId}`;
      const state = snapshot(updated);
      socket.emit("timer_sync", state);
      if (updated.isPublic === false) {
        // Never send private round identifiers or deadlines to the base room.
        socket.to(room).emit("timer_refresh", { eventId });
      } else {
        socket.to(room).emit("timer_sync", state);
      }
    } catch {
      fail("Unable to update round timer.");
    }
  });
}

module.exports = { registerRoundTimer, transition };
