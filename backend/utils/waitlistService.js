const crypto = require("crypto");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Registration = require("../models/Registration");

const DEFAULT_PROMOTION_OFFER_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * A solo registration consumes one seat. A fully accepted team consumes one
 * seat for every team member, including its leader.
 */
function getRegistrationSeatCount(registration) {
  if (registration?.registrationType !== "team") {
    return 1;
  }

  return Math.max(
    1,
    Array.isArray(registration.teamMembers) ? registration.teamMembers.length : 1
  );
}

function hasUnlimitedCapacity(maxParticipants) {
  // Only null / undefined / 0 mean unlimited, matching the atomic seat
  // reservation filter. Negative legacy values must not plan promotions
  // that reserveSeatsInSession can never reserve.
  return (
    maxParticipants === null ||
    maxParticipants === undefined ||
    maxParticipants === 0
  );
}

function canFitSeats(maxParticipants, occupiedSeats, requestedSeats) {
  return (
    hasUnlimitedCapacity(maxParticipants) ||
    occupiedSeats + requestedSeats <= maxParticipants
  );
}

/**
 * The input waitlist must already be ordered FIFO. A team that cannot fit is
 * skipped so a smaller later entry can use the currently available seats.
 */
function selectNextEligible(waitlist, occupiedSeats, maxParticipants) {
  return waitlist.find((registration) =>
    canFitSeats(
      maxParticipants,
      occupiedSeats,
      getRegistrationSeatCount(registration)
    )
  ) || null;
}

function planWaitlistPromotion(waitlist, occupiedSeats, maxParticipants) {
  const remaining = waitlist.slice();
  const promoted = [];
  let plannedSeatCount = occupiedSeats;

  while (remaining.length > 0) {
    const candidate = selectNextEligible(
      remaining,
      plannedSeatCount,
      maxParticipants
    );
    if (!candidate) break;

    const index = remaining.findIndex(
      (entry) => entry._id?.toString() === candidate._id?.toString()
    );
    remaining.splice(index, 1);
    promoted.push(candidate);
    plannedSeatCount += getRegistrationSeatCount(candidate);
  }

  return {
    promoted,
    occupiedSeats: plannedSeatCount,
  };
}

function getSeatCountAfterCancellation(occupiedSeats, registrationOrSeatCount) {
  const seats =
    typeof registrationOrSeatCount === "number"
      ? registrationOrSeatCount
      : getRegistrationSeatCount(registrationOrSeatCount);
  return Math.max(0, occupiedSeats - seats);
}

async function ensureRegisteredSeatCount(eventId, session) {
  const event = await Event.findById(eventId).session(session);
  if (!event) {
    const error = new Error("Event not found.");
    error.statusCode = 404;
    throw error;
  }

  // Older Event documents have no counter. Initialize it from confirmed seats
  // exactly once, inside the transaction that will update the Event document.
  if (event.registeredParticipantCount == null) {
    const registrations = await Registration.find({
      event: eventId,
      status: "registered",
    })
      .select("registrationType teamMembers")
      .session(session)
      .lean();

    event.registeredParticipantCount = registrations.reduce(
      (total, registration) => total + getRegistrationSeatCount(registration),
      0
    );
    await event.save({ session });
  }

  return event;
}

async function reserveSeatsInSession(eventId, seats, session) {
  await ensureRegisteredSeatCount(eventId, session);

  // Even a full-capacity decision writes the Event document. This serializes
  // concurrent "join waitlist", cancellation and promotion decisions.
  await Event.updateOne(
    { _id: eventId },
    { $inc: { registrationRevision: 1 } },
    { session }
  );

  return Event.findOneAndUpdate(
    {
      _id: eventId,
      $or: [
        { maxParticipants: null },
        { maxParticipants: 0 },
        {
          $expr: {
            $lte: [
              {
                $add: [
                  { $ifNull: ["$registeredParticipantCount", 0] },
                  seats,
                ],
              },
              "$maxParticipants",
            ],
          },
        },
      ],
    },
    {
      $inc: { registeredParticipantCount: seats },
    },
    {
      new: true,
      session,
    }
  );
}

async function releaseSeatsInSession(eventId, seats, session) {
  const event = await ensureRegisteredSeatCount(eventId, session);

  if (event.registeredParticipantCount < seats) {
    throw new Error(
      "Unable to release registration seats because the event capacity counter is inconsistent."
    );
  }

  const nextSeatCount = getSeatCountAfterCancellation(
    event.registeredParticipantCount,
    seats
  );
  const result = await Event.findOneAndUpdate(
    {
      _id: eventId,
      registeredParticipantCount: event.registeredParticipantCount,
    },
    {
      $set: { registeredParticipantCount: nextSeatCount },
      $inc: { registrationRevision: 1 },
    },
    {
      new: true,
      session,
    }
  );

  if (!result) {
    throw new Error(
      "Unable to release registration seats because the event capacity changed concurrently."
    );
  }

  return result;
}

async function promoteWaitlistedInSession(eventId, session, options = {}) {
  const event = await ensureRegisteredSeatCount(eventId, session);

  // Serialize waitlist insertion/removal with promotion, including cases where
  // no queued group can fit in the currently available capacity.
  await Event.updateOne(
    { _id: eventId },
    { $inc: { registrationRevision: 1 } },
    { session }
  );

  let occupiedSeats = event.registeredParticipantCount;

  const waiting = await Registration.find({
    event: eventId,
    status: "waitlisted",
  })
    .sort({ waitlistedAt: 1, registeredAt: 1, _id: 1 })
    .session(session);

  const promotionPlan = planWaitlistPromotion(
    waiting,
    occupiedSeats,
    event.maxParticipants
  );
  const promoted = [];
  const requireConfirmation = Boolean(options.requireConfirmation);
  const offerTtlMs =
    Number.isInteger(options.offerTtlMs) && options.offerTtlMs > 0
      ? options.offerTtlMs
      : DEFAULT_PROMOTION_OFFER_TTL_MS;

  for (const candidate of promotionPlan.promoted) {
    const seats = getRegistrationSeatCount(candidate);
    const reservation = await reserveSeatsInSession(eventId, seats, session);

    if (!reservation) {
      // Capacity may have changed since the initial read. The transaction's
      // Event write above makes a concurrent capacity change conflict/retry.
      break;
    }

    const now = options.now instanceof Date ? options.now : new Date();
    const promotionOffer = requireConfirmation
      ? {
          token: crypto.randomBytes(24).toString("hex"),
          promotedAt: now,
          expiresAt: new Date(now.getTime() + offerTtlMs),
          confirmedAt: null,
          expiredAt: null,
        }
      : {
          token: null,
          promotedAt: now,
          expiresAt: null,
          confirmedAt: now,
          expiredAt: null,
        };

    const updatedRegistration = await Registration.findOneAndUpdate(
      {
        _id: candidate._id,
        status: "waitlisted",
      },
      {
        $set: {
          status: "registered",
          registeredAt: now,
          waitlistedAt: null,
          promotionOffer,
        },
      },
      {
        new: true,
        session,
      }
    );

    if (!updatedRegistration) {
      // Do not retain a seat reservation if the queue entry was removed.
      await Event.updateOne(
        { _id: eventId },
        {
          $inc: {
            registeredParticipantCount: -seats,
            registrationRevision: 1,
          },
        },
        { session }
      );
      continue;
    }

    occupiedSeats += seats;
    promoted.push(updatedRegistration);
  }

  return promoted;
}

async function runInEventTransaction(work) {
  const session = await mongoose.startSession();

  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function promoteWaitlistedRegistrations(eventId, options = {}) {
  return runInEventTransaction((session) =>
    promoteWaitlistedInSession(eventId, session, options)
  );
}

/**
 * Confirms a time-boxed waitlist promotion offer using its cryptographic token.
 */
async function confirmPromotedRegistration(registrationId, token, now = new Date()) {
  if (!token || typeof token !== "string") {
    return null;
  }

  return Registration.findOneAndUpdate(
    {
      _id: registrationId,
      status: "registered",
      "promotionOffer.token": token,
      "promotionOffer.confirmedAt": null,
      "promotionOffer.expiredAt": null,
      "promotionOffer.expiresAt": { $gt: now },
    },
    {
      $set: {
        "promotionOffer.confirmedAt": now,
      },
    },
    { new: true }
  );
}

/**
 * Reclaims expired unconfirmed promotion offers inside a transaction, releases
 * their seats, and immediately promotes the next eligible FIFO waitlist entries.
 */
async function expireStalePromotionsInSession(
  eventId,
  session,
  options = {}
) {
  const now = options.now instanceof Date ? options.now : new Date();
  const expiredOffers = await Registration.find({
    event: eventId,
    status: "registered",
    "promotionOffer.confirmedAt": null,
    "promotionOffer.expiredAt": null,
    "promotionOffer.expiresAt": { $lte: now },
  }).session(session);

  const expiredIds = [];
  for (const offer of expiredOffers) {
    const marked = await Registration.findOneAndUpdate(
      {
        _id: offer._id,
        status: "registered",
        "promotionOffer.confirmedAt": null,
        "promotionOffer.expiredAt": null,
      },
      {
        $set: {
          status: "cancelled",
          "promotionOffer.expiredAt": now,
        },
      },
      { new: true, session }
    );

    if (marked) {
      await releaseSeatsInSession(
        eventId,
        getRegistrationSeatCount(marked),
        session
      );
      expiredIds.push(marked._id);
    }
  }

  const promoted = await promoteWaitlistedInSession(eventId, session, options);
  return { expiredIds, promoted };
}

async function reclaimExpiredWaitlistOffers(eventId, options = {}) {
  return runInEventTransaction((session) =>
    expireStalePromotionsInSession(eventId, session, options)
  );
}

async function getWaitlistOfferSummary(eventId) {
  const [waitlist, pendingOffers] = await Promise.all([
    Registration.find({ event: eventId, status: "waitlisted" })
      .sort({ waitlistedAt: 1, registeredAt: 1, _id: 1 })
      .select("_id participant registrationType teamName teamMembers waitlistedAt")
      .lean(),
    Registration.find({
      event: eventId,
      status: "registered",
      "promotionOffer.token": { $ne: null },
      "promotionOffer.confirmedAt": null,
      "promotionOffer.expiredAt": null,
    })
      .select("_id participant registrationType teamName promotionOffer")
      .lean(),
  ]);

  return {
    waitlist: waitlist.map((entry, index) => ({
      ...entry,
      position: index + 1,
      seats: getRegistrationSeatCount(entry),
    })),
    pendingOffers,
  };
}

module.exports = {
  DEFAULT_PROMOTION_OFFER_TTL_MS,
  getRegistrationSeatCount,
  hasUnlimitedCapacity,
  canFitSeats,
  selectNextEligible,
  planWaitlistPromotion,
  getSeatCountAfterCancellation,
  ensureRegisteredSeatCount,
  reserveSeatsInSession,
  releaseSeatsInSession,
  promoteWaitlistedInSession,
  runInEventTransaction,
  promoteWaitlistedRegistrations,
  confirmPromotedRegistration,
  expireStalePromotionsInSession,
  reclaimExpiredWaitlistOffers,
  getWaitlistOfferSummary,
};
