const Round = require("../models/Round");
const Submission = require("../models/Submission");
const { getRegistrationSeatCount, hasUnlimitedCapacity } = require("./waitlistService");

/**
 * Compute occupied participant seats for an existing Submission document.
 * Solo registrations produce an empty teamMembers array on Submission (1 seat);
 * team registrations copy their accepted teamMembers roster onto Submission.
 */
function getSubmissionSeatCount(submission) {
  if (Array.isArray(submission?.teamMembers) && submission.teamMembers.length > 0) {
    return submission.teamMembers.length;
  }
  return 1;
}

/**
 * Lazily initialize Round.acceptedParticipantCount once from persisted submissions
 * for pre-existing rounds that predate the denormalized counter.
 */
async function ensureAcceptedRoundSeatCount(roundId, roundDoc = null) {
  if (!roundId) {
    return null;
  }

  const existingRound =
    roundDoc ||
    (await Round.findOne(
      { _id: roundId },
      "maxParticipants acceptedParticipantCount"
    ).lean());

  if (!existingRound) {
    return null;
  }

  if (existingRound.acceptedParticipantCount != null) {
    return existingRound;
  }

  const existingSubmissions = await Submission.find({ round: roundId })
    .select("teamMembers")
    .lean();
  const initialSeats = existingSubmissions.reduce(
    (total, submission) => total + getSubmissionSeatCount(submission),
    0
  );

  // Only set if still null so a concurrent initializer/reservation is never overwritten.
  const initialized = await Round.findOneAndUpdate(
    { _id: roundId, acceptedParticipantCount: null },
    { $set: { acceptedParticipantCount: initialSeats } },
    { new: true }
  );

  return (
    initialized ||
    (await Round.findOne(
      { _id: roundId },
      "maxParticipants acceptedParticipantCount"
    ).lean())
  );
}

/**
 * Atomically reserve `seats` participant capacity on a bounded round before
 * uploading files or creating a Submission record.
 * Returns null if the round capacity has been reached, or the updated Round
 * (or `{ unlimited: true }` when maxParticipants is null / undefined / 0).
 */
async function reserveRoundSeats(roundId, seats, roundDoc = null) {
  if (!roundId || !Number.isInteger(seats) || seats <= 0) {
    return null;
  }

  if (roundDoc && hasUnlimitedCapacity(roundDoc.maxParticipants)) {
    return { unlimited: true, round: roundDoc };
  }

  await ensureAcceptedRoundSeatCount(roundId, roundDoc);

  return Round.findOneAndUpdate(
    {
      _id: roundId,
      $or: [
        { maxParticipants: null },
        { maxParticipants: { $lte: 0 } },
        {
          $expr: {
            $lte: [
              { $add: [{ $ifNull: ["$acceptedParticipantCount", 0] }, seats] },
              "$maxParticipants",
            ],
          },
        },
      ],
    },
    { $inc: { acceptedParticipantCount: seats } },
    { new: true }
  );
}

/**
 * Release previously reserved participant seats when an upload/create fails
 * or when a submission for that round is deleted.
 */
async function releaseRoundSeats(roundId, seats) {
  if (!roundId || !Number.isInteger(seats) || seats <= 0) {
    return null;
  }

  return Round.findOneAndUpdate(
    { _id: roundId, acceptedParticipantCount: { $gte: seats } },
    { $inc: { acceptedParticipantCount: -seats } },
    { new: true }
  );
}

module.exports = {
  getRegistrationSeatCount,
  getSubmissionSeatCount,
  hasUnlimitedCapacity,
  ensureAcceptedRoundSeatCount,
  reserveRoundSeats,
  releaseRoundSeats,
};
