const SUBMISSION_REQUIREMENT_KEYS = [
  "requireRepoUrl",
  "requireDemoUrl",
  "requireVideoUrl",
  "requirePitchDeck",
];

const DEFAULT_ROUND_SUBMISSION_REQUIREMENTS = Object.freeze({
  requireRepoUrl: true,
  requireDemoUrl: false,
  requireVideoUrl: false,
  requirePitchDeck: false,
});

const URL_REQUIREMENT_RULES = [
  ["requireRepoUrl", "repoUrl", "Code repository URL is required for this round."],
  ["requireDemoUrl", "demoUrl", "Live demo URL is required for this round."],
  ["requireVideoUrl", "videoUrl", "Demo video URL is required for this round."],
];

/**
 * Validate and normalize round `submissionRequirements` on create or update.
 * Rejects non-object payloads, unknown keys, and non-boolean flag values.
 */
function parseRoundSubmissionRequirements(raw, { base = null, omitIfUndefined = false } = {}) {
  if (raw === undefined) {
    if (omitIfUndefined) {
      return { value: undefined };
    }
    return { value: { ...(base || DEFAULT_ROUND_SUBMISSION_REQUIREMENTS) } };
  }

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "submissionRequirements must be an object." };
  }

  const normalized = { ...(base || DEFAULT_ROUND_SUBMISSION_REQUIREMENTS) };
  for (const [key, val] of Object.entries(raw)) {
    if (!SUBMISSION_REQUIREMENT_KEYS.includes(key)) {
      return { error: `Unknown submissionRequirements key: ${key}.` };
    }
    if (typeof val !== "boolean") {
      return { error: `submissionRequirements.${key} must be a boolean.` };
    }
    normalized[key] = val;
  }

  return { value: normalized };
}

/**
 * Authoritatively validate submission deliverables against a round's requirements.
 * When no round is selected, preserves the event-level file-required rule.
 */
function validateSubmissionAgainstRound(round, { repoUrl, demoUrl, videoUrl, hasFile }) {
  if (!round) {
    if (!hasFile) {
      return { error: "Pitch deck / deliverable file is required." };
    }
    return { error: null };
  }

  const requirements = round.submissionRequirements;
  if (!requirements || typeof requirements !== "object") {
    return { error: null };
  }

  const values = { repoUrl, demoUrl, videoUrl };
  for (const [flag, field, message] of URL_REQUIREMENT_RULES) {
    if (requirements[flag] === true) {
      const val = values[field];
      if (typeof val !== "string" || !val.trim()) {
        return { error: message };
      }
    }
  }

  if (requirements.requirePitchDeck === true && !hasFile) {
    return { error: "Pitch deck file is required for this round." };
  }

  return { error: null };
}

module.exports = {
  SUBMISSION_REQUIREMENT_KEYS,
  DEFAULT_ROUND_SUBMISSION_REQUIREMENTS,
  parseRoundSubmissionRequirements,
  validateSubmissionAgainstRound,
};
