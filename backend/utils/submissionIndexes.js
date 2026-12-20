const Submission = require("../models/Submission");

// Previous one-submission-per-event unique indexes, replaced by round-scoped ones:
// { event: 1, participant: 1 } and { event: 1, registration: 1 }.
const LEGACY_SUBMISSION_INDEXES = ["event_1_participant_1", "event_1_registration_1"];

const NAMESPACE_NOT_FOUND = 26;
const INDEX_NOT_FOUND = 27;

/**
 * Databases created before round-scoped submissions still have unique indexes on
 * { event, participant } and/or { event, registration }, which would keep rejecting
 * a participant's or team's submission for a later round. Mongoose builds new indexes
 * but never drops old ones, so drop the legacy indexes (if present) and ensure the
 * round-scoped unique indexes from the Submission schema exist.
 *
 * Idempotent and safe to run on every startup, including from several
 * instances at once.
 */
async function migrateSubmissionUniqueIndexes(model = Submission) {
  let indexes = [];
  try {
    indexes = await model.collection.indexes();
  } catch (err) {
    if (err?.code !== NAMESPACE_NOT_FOUND) throw err;
  }

  const droppedLegacyIndexes = [];
  for (const name of LEGACY_SUBMISSION_INDEXES) {
    if (!indexes.some((index) => index.name === name)) continue;
    try {
      await model.collection.dropIndex(name);
      droppedLegacyIndexes.push(name);
    } catch (err) {
      if (err?.code !== INDEX_NOT_FOUND) throw err;
    }
  }

  await model.createIndexes();
  return { droppedLegacyIndexes };
}

module.exports = { LEGACY_SUBMISSION_INDEXES, migrateSubmissionUniqueIndexes };
