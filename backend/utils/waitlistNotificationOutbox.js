const WaitlistNotificationOutbox = require("../models/WaitlistNotificationOutbox");
const Registration = require("../models/Registration");
const { notifyOffer } = require("./waitlistNotifications");

const MAX_ATTEMPTS = 12;
const LEASE_MS = 2 * 60 * 1000;
const BASE_RETRY_MS = 30 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;

async function deliverPendingWaitlistNotifications(now = new Date(), limit = 100) {
  let delivered = 0;
  for (let index = 0; index < limit; index += 1) {
    const leaseExpiredAt = new Date(now.getTime() - LEASE_MS);
    const job = await WaitlistNotificationOutbox.findOneAndUpdate(
      {
        $or: [
          { status: "pending", nextAttemptAt: { $lte: now } },
          { status: "processing", lockedAt: { $lte: leaseExpiredAt } },
        ],
      },
      { $set: { status: "processing", lockedAt: now } },
      { new: true, sort: { nextAttemptAt: 1, _id: 1 } }
    );
    if (!job) break;

    try {
      const registration = await Registration.findById(job.registration);
      if (!registration) {
        await WaitlistNotificationOutbox.updateOne(
          { _id: job._id, status: "processing" },
          { $set: { status: "sent", sentAt: now, lockedAt: null, lastError: "Registration no longer exists." } }
        );
        delivered += 1;
        continue;
      }
      await notifyOffer(registration, job.type === "expired");
      await WaitlistNotificationOutbox.updateOne(
        { _id: job._id, status: "processing" },
        { $set: { status: "sent", sentAt: new Date(), lockedAt: null, lastError: "" } }
      );
      delivered += 1;
    } catch (error) {
      const attempts = (job.attempts || 0) + 1;
      const delay = Math.min(BASE_RETRY_MS * (2 ** Math.min(attempts - 1, 10)), MAX_RETRY_MS);
      await WaitlistNotificationOutbox.updateOne(
        { _id: job._id, status: "processing" },
        {
          $set: {
            status: "pending",
            attempts,
            lockedAt: null,
            nextAttemptAt: new Date(now.getTime() + delay),
            lastError: String(error?.message || error).slice(0, 1000),
          },
        }
      );
      if (attempts >= MAX_ATTEMPTS) {
        console.error("Waitlist notification reached retry limit:", job._id, error?.message || error);
      }
    }
  }
  return delivered;
}

module.exports = { deliverPendingWaitlistNotifications };
