/**
 * Centralized AI configuration.
 * All OpenRouter/AI calls must use AI_MAX_TOKENS from this module.
 * Set AI_MAX_TOKENS in backend/.env to control globally.
 */
const AI_MAX_TOKENS = parseInt(process.env.AI_MAX_TOKENS, 10) || 2048;
const DEFAULT_SHORTLIST_BATCH_SIZE = 5;
const MAX_SHORTLIST_BATCH_SIZE = 20;

/**
 * Validates AI_SHORTLIST_BATCH_SIZE as a bounded positive safe integer.
 * Missing or empty values fall back to DEFAULT_SHORTLIST_BATCH_SIZE (5).
 * @param {string|number|undefined|null} rawValue
 * @returns {number}
 */
const validateShortlistBatchSize = (rawValue) => {
  if (rawValue === undefined || rawValue === null) {
    return DEFAULT_SHORTLIST_BATCH_SIZE;
  }

  const trimmed = String(rawValue).trim();
  if (trimmed === "") {
    return DEFAULT_SHORTLIST_BATCH_SIZE;
  }

  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid AI_SHORTLIST_BATCH_SIZE value "${rawValue}". Expected a positive integer between 1 and ${MAX_SHORTLIST_BATCH_SIZE}.`
    );
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_SHORTLIST_BATCH_SIZE) {
    throw new Error(
      `Invalid AI_SHORTLIST_BATCH_SIZE value "${rawValue}". Expected a positive integer between 1 and ${MAX_SHORTLIST_BATCH_SIZE}.`
    );
  }

  return parsed;
};

// Fail fast at startup/module load when AI_SHORTLIST_BATCH_SIZE is explicitly invalid.
const AI_SHORTLIST_BATCH_SIZE = validateShortlistBatchSize(process.env.AI_SHORTLIST_BATCH_SIZE);

/**
 * Returns token cap for a specific context, bounded by the global cap.
 * @param {number} contextLimit - Optional per-call maximum
 */
const getMaxTokens = (contextLimit = null) => {
  if (contextLimit && contextLimit < AI_MAX_TOKENS) return contextLimit;
  return AI_MAX_TOKENS;
};

module.exports = {
  AI_MAX_TOKENS,
  AI_SHORTLIST_BATCH_SIZE,
  DEFAULT_SHORTLIST_BATCH_SIZE,
  MAX_SHORTLIST_BATCH_SIZE,
  getMaxTokens,
  validateShortlistBatchSize,
};
