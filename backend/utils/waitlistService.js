const { randomUUID } = require("node:crypto");
const OFFER_MS = 24 * 60 * 60 * 1000;
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const WaitlistNotificationOutbox = require("../models/WaitlistNotificationOutbox");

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
      status: { $in: ["registered", "offered"] },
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

/**
 * Compute currently occupied confirmed participant seats for an event using the
 * same solo/team seat semantics as registration and waitlist services, and
 * atomically backfill `Event.registeredParticipantCount` when null.
 */
async function resolveEventOccupiedSeats(event) {
  if (event.registeredParticipantCount != null) {
    return event.registeredParticipantCount;
  }

  const registrations = await Registration.find({
    event: event._id,
    status: "registered",
  })
    .select("registrationType teamMembers")
    .lean();

  const initialSeats = registrations.reduce(
    (total, registration) => total + getRegistrationSeatCount(registration),
    0
  );

  const initialized = await Event.findOneAndUpdate(
    { _id: event._id, registeredParticipantCount: null },
    { $set: { registeredParticipantCount: initialSeats } },
    { new: true }
  );

  if (initialized) {
    return initialized.registeredParticipantCount;
  }

  const latest = await Event.findById(event._id);
  return latest?.registeredParticipantCount ?? initialSeats;
}

const SAFE_EVENT_UPDATE_FIELDS = new Set([
  "title",
  "description",
  "category",
  "eventType",
  "location",
  "locationGeo",
  "virtualLink",
  "registrationStart",
  "registrationEnd",
  "eventStart",
  "eventEnd",
  "submissionDeadline",
  "maxParticipants",
  "status",
  "visibility",
  "allowSolo",
  "allowTeam",
  "minTeamSize",
  "maxTeamSize",
]);

function sanitizeEventUpdatePayload(rawUpdate) {
  const sanitized = {};
  if (!rawUpdate || typeof rawUpdate !== "object") {
    return sanitized;
  }

  for (const field of SAFE_EVENT_UPDATE_FIELDS) {
    if (!Object.hasOwn(rawUpdate, field)) continue;
    const value = rawUpdate[field];
    if (value === undefined) continue;
    if (value === null || typeof value === "string" || typeof value === "boolean") {
      sanitized[field] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      sanitized[field] = Number(value);
    } else if (value instanceof Date) {
      sanitized[field] = new Date(value.getTime());
    } else if (
      field === "locationGeo" &&
      typeof value === "object" &&
      Array.isArray(value.coordinates) &&
      value.coordinates.length === 2
    ) {
      sanitized[field] = {
        type: "Point",
        coordinates: [Number(value.coordinates[0]), Number(value.coordinates[1])],
      };
    }
  }

  return sanitized;
}

/**
 * Atomically update event details (and optional `maxParticipants`) while
 * enforcing that a finite capacity cannot be set below already occupied seats.
 * Returns `{ event }` on success or `{ conflict: true, minimumAllowedCapacity }`.
 */
async function updateEventWithCapacityGuard({ event, updatedData, populate }) {
  const safeSet = sanitizeEventUpdatePayload(updatedData);
  const nextCapacity = safeSet.maxParticipants;
  const boundedTarget =
    nextCapacity !== undefined && !hasUnlimitedCapacity(nextCapacity);

  if (!boundedTarget) {
    let query = Event.findOneAndUpdate(
      { _id: event._id },
      { $set: safeSet, $inc: { registrationRevision: 1 } },
      { new: true, runValidators: true }
    );
    if (populate && typeof query?.populate === "function") {
      query = query.populate(populate);
    }
    return { event: await query };
  }

  const maxAllowed = Number(nextCapacity);
  const occupiedSeats = await resolveEventOccupiedSeats(event);
  if (occupiedSeats > maxAllowed) {
    return { conflict: true, minimumAllowedCapacity: occupiedSeats };
  }

  let query = Event.findOneAndUpdate(
    {
      _id: event._id,
      registeredParticipantCount: { $lte: maxAllowed },
    },
    {
      $set: safeSet,
      $inc: { registrationRevision: 1 },
    },
    { new: true, runValidators: true }
  );
  if (populate && typeof query?.populate === "function") {
    query = query.populate(populate);
  }

  const updatedEvent = await query;
  if (!updatedEvent) {
    const latest = await Event.findById(event._id);
    const minimumAllowedCapacity =
      latest?.registeredParticipantCount ?? occupiedSeats;
    return { conflict: true, minimumAllowedCapacity };
  }

  return { event: updatedEvent };
}

async function promoteWaitlistedInSession(eventId, session) {
  const event = await ensureRegisteredSeatCount(eventId, session);

  // Serialize waitlist insertion/removal with promotion, including cases where
  // no queued group can fit in the currently available capacity.
  await Event.updateOne(
    { _id: eventId },
    { $inc: { registrationRevision: 1 } },
    { session }
  );

  if (event.status && event.status !== "published") return [];
  if (event.registrationEnd && new Date(event.registrationEnd) < new Date()) return [];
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

  for (const candidate of promotionPlan.promoted) {
    const seats = getRegistrationSeatCount(candidate);
    const reservation = await reserveSeatsInSession(eventId, seats, session);

    if (!reservation) {
      // Capacity may have changed since the initial read. The transaction's
      // Event write above makes a concurrent capacity change conflict/retry.
      break;
    }

    const now = new Date();
    const updatedRegistration = await Registration.findOneAndUpdate(
      {
        _id: candidate._id,
        status: "waitlisted",
      },
      {
        $set: {
          status: "offered",
          promotionToken: randomUUID(),
          promotionExpiresAt: new Date(now.getTime() + OFFER_MS),
          registeredAt: now,
          waitlistedAt: null,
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

    // Persist the notification intent in the same transaction as the offer.
    // A worker can safely retry delivery after a crash or transient provider error.
    await WaitlistNotificationOutbox.updateOne(
      { registration: updatedRegistration._id, type: "promotion" },
      {
        $setOnInsert: {
          registration: updatedRegistration._id,
          event: eventId,
          participant: updatedRegistration.participant,
          type: "promotion",
          status: "pending",
          attempts: 0,
          nextAttemptAt: now,
        },
      },
      { upsert: true, session }
    );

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

async function promoteWaitlistedRegistrations(eventId) {
  return runInEventTransaction((session) =>
    promoteWaitlistedInSession(eventId, session)
  );
}

async function confirmPromotion(eventId, participant, token) {
  if (typeof token !== "string" || !token) return null;
  return runInEventTransaction(async (session) => {
    await Event.updateOne({ _id: eventId }, { $inc: { registrationRevision: 1 } }, { session });
    return Registration.findOneAndUpdate(
      { event: eventId, participant, status: "offered", promotionToken: token,
        promotionExpiresAt: { $gt: new Date() } },
      { $set: { status: "registered", registeredAt: new Date(),
        promotionExpiresAt: null, promotionToken: null } },
      { new: true, session }
    );
  });
}

async function expirePromotion(eventId, registrationId, now = new Date()) {
  return runInEventTransaction(async (session) => {
    await ensureRegisteredSeatCount(eventId, session);
    const expired = await Registration.findOneAndUpdate(
      { _id: registrationId, event: eventId, status: "offered",
        promotionExpiresAt: { $lte: now } },
      { $set: { status: "cancelled", promotionExpiresAt: null, promotionToken: null } },
      { new: true, session }
    );
    if (!expired) return null;
    await releaseSeatsInSession(eventId, getRegistrationSeatCount(expired), session);
    await WaitlistNotificationOutbox.updateOne(
      { registration: expired._id, type: "expired" },
      {
        $setOnInsert: {
          registration: expired._id,
          event: eventId,
          participant: expired.participant,
          type: "expired",
          status: "pending",
          attempts: 0,
          nextAttemptAt: now,
        },
      },
      { upsert: true, session }
    );
    const promoted = await promoteWaitlistedInSession(eventId, session);
    return { expired, promoted };
  });
}

module.exports = {
  confirmPromotion,
  expirePromotion,
  getRegistrationSeatCount,
  hasUnlimitedCapacity,
  canFitSeats,
  selectNextEligible,
  planWaitlistPromotion,
  getSeatCountAfterCancellation,
  ensureRegisteredSeatCount,
  resolveEventOccupiedSeats,
  updateEventWithCapacityGuard,
  reserveSeatsInSession,
  releaseSeatsInSession,
  promoteWaitlistedInSession,
  runInEventTransaction,
  promoteWaitlistedRegistrations,
};
