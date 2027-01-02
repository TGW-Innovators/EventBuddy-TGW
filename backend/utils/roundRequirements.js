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
  [
    "requireRepoUrl",
    "repoUrl",
    "Code repository URL is required for this round.",
    "Code repository URL must be a valid http:// or https:// URL.",
  ],
  [
    "requireDemoUrl",
    "demoUrl",
    "Live demo URL is required for this round.",
    "Live demo URL must be a valid http:// or https:// URL.",
  ],
  [
    "requireVideoUrl",
    "videoUrl",
    "Demo video URL is required for this round.",
    "Demo video URL must be a valid http:// or https:// URL.",
  ],
];

/**
 * Validate that a submitted URL parses cleanly and uses an explicit `http:` or `https:` protocol.
 */
function isValidSubmissionUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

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
  for (const [flag, field, missingMessage, invalidMessage] of URL_REQUIREMENT_RULES) {
    if (requirements[flag] === true) {
      const val = values[field];
      if (typeof val !== "string" || !val.trim()) {
        return { error: missingMessage };
      }
      if (!isValidSubmissionUrl(val)) {
        return { error: invalidMessage };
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
