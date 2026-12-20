const { z } = require("zod");

const MAX_REASON_LENGTH = 500;
const MAX_ADVICE_LENGTH = 500;

// Non-empty after trimming; longer text is cut to the given limit.
const boundedText = (max) =>
  z
    .string()
    .trim()
    .min(1)
    .transform((text) => text.slice(0, max));

// Strict shape of one AI-ranked match. Unknown keys are stripped.
const rankedMatchSchema = z.object({
  id: z.string().trim().min(1),
  compatibilityScore: z.number().finite().min(1).max(100),
  reason: boundedText(MAX_REASON_LENGTH),
});

const overallAdviceSchema = boundedText(MAX_ADVICE_LENGTH);

/**
 * Parses the model's message content as JSON, tolerating a surrounding
 * ```json code fence. Returns null when the content is not valid JSON.
 */
function parseAiJson(content) {
  if (typeof content !== "string") return null;
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

/**
 * Validates an AI matching result against the candidates that were sent to the model.
 *
 * - Returns null when the result is unusable (not an object, or rankedMatches is not an array).
 * - Keeps only matches whose id is one of candidateIds, dropping unknown and duplicate ids
 *   (first occurrence wins) and entries that fail the schema.
 * - Scores must be finite numbers from 1 to 100 and are rounded to whole numbers.
 * - reason and overallAdvice are trimmed and capped in length; invalid advice becomes "".
 * - Only id, compatibilityScore and reason are passed through for each match.
 */
function sanitizeAiMatchResult(result, candidateIds) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  if (!Array.isArray(result.rankedMatches)) return null;

  const allowedIds = new Set((candidateIds || []).map(String));
  const seenIds = new Set();
  const rankedMatches = [];

  for (const entry of result.rankedMatches) {
    const parsed = rankedMatchSchema.safeParse(entry);
    if (!parsed.success) continue;

    const { id, compatibilityScore, reason } = parsed.data;
    if (!allowedIds.has(id) || seenIds.has(id)) continue;

    seenIds.add(id);
    rankedMatches.push({ id, compatibilityScore: Math.round(compatibilityScore), reason });
  }

  const advice = overallAdviceSchema.safeParse(result.overallAdvice);

  return {
    rankedMatches,
    overallAdvice: advice.success ? advice.data : "",
  };
}

module.exports = {
  MAX_REASON_LENGTH,
  MAX_ADVICE_LENGTH,
  parseAiJson,
  sanitizeAiMatchResult,
};
