const Round = require("../models/Round");

function scheduledStatus(round, now) {
  const { status, event, startDate, endDate, schedulePaused } = round;
  if (schedulePaused || !["upcoming", "active"].includes(status)) return status;
  if (!event || !["published", "ongoing"].includes(event.status)) return status;
  if (event.eventStart && now < event.eventStart) return status;

  // A late worker must never briefly reopen an expired round.
  if (endDate && now >= endDate) return "completed";
  if (startDate && now >= startDate) return "active";
  return status;
}

async function reconcileRounds(io, now = new Date()) {
  const due = Round.find({
    status: { $in: ["upcoming", "active"] },
    schedulePaused: { $ne: true },
    $or: [
      { status: "upcoming", startDate: { $lte: now } },
      { endDate: { $lte: now } },
    ],
  })
    .select("event status schedulePaused startDate endDate")
    .populate("event", "status eventStart")
    .lean()
    .cursor({ batchSize: 100 });

  const notified = new Set();
  for await (const round of due) {
    const status = scheduledStatus(round, now);
    if (status === round.status) continue;

    // Only the worker that still sees the original schedule and wins the
    // conditional write may notify clients. A concurrent cancellation wins.
    const eventId = round.event._id;
    try {
      const result = await Round.updateOne(
        {
          _id: round._id,
          event: eventId,
          status: round.status,
          schedulePaused: { $ne: true },
          startDate: round.startDate ?? null,
          endDate: round.endDate ?? null,
        },
        { $set: { status } },
        { runValidators: true }
      );
      if (result.modifiedCount) notified.add(String(eventId));
    } catch (err) {
      console.error("Could not reconcile round", round._id, err);
    }
  }

  // Event members have different round visibility. Reload via the authorized API.
  for (const eventId of notified) {
    io.to(`event_${eventId}`).emit("rounds_updated", { eventId });
  }
}

function startRoundLifecycle(io) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await reconcileRounds(io);
    } catch (err) {
      console.error("Round reconciliation failed", err);
    } finally {
      running = false;
    }
  }
  void tick();
  return setInterval(tick, 60_000).unref();
}

module.exports = { scheduledStatus, reconcileRounds, startRoundLifecycle };
