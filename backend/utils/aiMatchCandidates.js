const DEFAULT_MAX_CANDIDATES = 20;
const HARD_MAX_CANDIDATES = 50;
const DEFAULT_PROMPT_CHAR_BUDGET = 12000;
const HARD_MAX_PROMPT_CHAR_BUDGET = 40000;

function parseBoundedInt(value, fallback, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return fallback;
  }
  return Math.min(parsed, max);
}

function getAiMatchBudget(env = process.env) {
  return {
    maxCandidates: parseBoundedInt(
      env.AI_MATCH_MAX_CANDIDATES,
      DEFAULT_MAX_CANDIDATES,
      HARD_MAX_CANDIDATES
    ),
    promptCharBudget: parseBoundedInt(
      env.AI_MATCH_PROMPT_CHAR_BUDGET,
      DEFAULT_PROMPT_CHAR_BUDGET,
      HARD_MAX_PROMPT_CHAR_BUDGET
    ),
  };
}

function normalizeList(values) {
  return (values || [])
    .map((value) => String(value).trim().toLowerCase())
    .filter(Boolean);
}

function overlapScore(myProfile, candidate) {
  const lookingFor = new Set(normalizeList(myProfile.lookingFor));
  const mySkills = new Set(normalizeList(myProfile.skills));
  const candidateSkills = new Set(normalizeList(candidate.skills));
  const candidateLookingFor = normalizeList(candidate.lookingFor);

  let score = 0;
  for (const skill of lookingFor) {
    if (candidateSkills.has(skill)) score += 2;
  }
  for (const skill of candidateLookingFor) {
    if (mySkills.has(skill)) score += 2;
  }
  if (
    myProfile.preferredTrack &&
    candidate.preferredTrack &&
    myProfile.preferredTrack === candidate.preferredTrack
  ) {
    score += 1;
  }
  return score;
}

const AI_MATCH_SYSTEM_PROMPT = `You are an expert hackathon team matchmaker. Given a participant's profile and a list of potential teammates, rank the best matches based on skill complementarity (the user's "lookingFor" should overlap with the candidate's "skills" and vice versa), compatible experience levels, shared track preferences, and overall team synergy.

Return a raw JSON object (no markdown, no code blocks) matching this exact format:
{
  "rankedMatches": [
    {
      "id": "<team request ID>",
      "compatibilityScore": <number 1-100>,
      "reason": "<1-2 sentence explanation of why this is a good match>"
    }
  ],
  "overallAdvice": "<1-2 sentence general advice for the participant>"
}`;

function buildAiMatchUserPrompt(myProfile, candidates) {
  return `My Profile:\n${JSON.stringify(myProfile, null, 2)}\n\nAvailable Candidates:\n${JSON.stringify(candidates, null, 2)}`;
}

function measureAiMatchPrompt(myProfile, candidates, systemPrompt = AI_MATCH_SYSTEM_PROMPT) {
  return systemPrompt.length + buildAiMatchUserPrompt(myProfile, candidates).length;
}

function selectAiMatchCandidates(myProfile, seekers, budget = getAiMatchBudget()) {
  const ranked = [...seekers].sort((left, right) => {
    const scoreDiff = overlapScore(myProfile, right) - overlapScore(myProfile, left);
    if (scoreDiff !== 0) return scoreDiff;
    return String(left.id).localeCompare(String(right.id));
  });

  const selected = [];
  const baseSize = measureAiMatchPrompt(myProfile, []);
  if (baseSize > budget.promptCharBudget) {
    return {
      candidates: [],
      bounded: seekers.length > 0,
      evaluatedCount: 0,
      eligibleCount: seekers.length,
      promptChars: baseSize,
    };
  }

  for (const candidate of ranked) {
    if (selected.length >= budget.maxCandidates) break;
    const next = [...selected, candidate];
    if (measureAiMatchPrompt(myProfile, next) > budget.promptCharBudget) {
      continue;
    }
    selected.push(candidate);
  }

  return {
    candidates: selected,
    bounded: selected.length < seekers.length,
    evaluatedCount: selected.length,
    eligibleCount: seekers.length,
    promptChars: measureAiMatchPrompt(myProfile, selected),
  };
}

function isProviderContextLimitError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  const code = String(error?.code || error?.error?.code || "").toLowerCase();
  return (
    code.includes("context_length") ||
    message.includes("context length") ||
    message.includes("maximum context") ||
    message.includes("context window") ||
    message.includes("too many tokens")
  );
}

module.exports = {
  DEFAULT_MAX_CANDIDATES,
  DEFAULT_PROMPT_CHAR_BUDGET,
  AI_MATCH_SYSTEM_PROMPT,
  getAiMatchBudget,
  buildAiMatchUserPrompt,
  measureAiMatchPrompt,
  selectAiMatchCandidates,
  isProviderContextLimitError,
};
