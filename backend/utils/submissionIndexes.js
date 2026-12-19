const Submission = require("../models/Submission");

// Name of the previous unique index on { event: 1, participant: 1 }.
const LEGACY_SUBMISSION_INDEX = "event_1_participant_1";

const NAMESPACE_NOT_FOUND = 26;
const INDEX_NOT_FOUND = 27;

/**
 * Databases created before round-scoped submissions still have the unique
 * { event, participant } index, which would keep rejecting a participant's
 * submission for a later round. Mongoose builds new indexes but never drops
 * old ones, so drop the legacy index (if present) and ensure the round-scoped
 * unique index from the Submission schema exists.
 *
 * Idempotent and safe to run on every startup, including from several
 * instances at once.
 */
async function migrateSubmissionUniqueIndex(model = Submission) {
  let indexes = [];
  try {
    indexes = await model.collection.indexes();
  } catch (err) {
    if (err?.code !== NAMESPACE_NOT_FOUND) throw err;
  }

  let droppedLegacyIndex = false;
  if (indexes.some((index) => index.name === LEGACY_SUBMISSION_INDEX)) {
    try {
      await model.collection.dropIndex(LEGACY_SUBMISSION_INDEX);
      droppedLegacyIndex = true;
    } catch (err) {
      if (err?.code !== INDEX_NOT_FOUND) throw err;
    }
  }

  await model.createIndexes();
  return { droppedLegacyIndex };
}

module.exports = { LEGACY_SUBMISSION_INDEX, migrateSubmissionUniqueIndex };
