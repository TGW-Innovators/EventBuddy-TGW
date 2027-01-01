export const DEFAULT_ROUND_SUBMISSION_REQUIREMENTS = Object.freeze({
  requireRepoUrl: true,
  requireDemoUrl: false,
  requireVideoUrl: false,
  requirePitchDeck: false,
});

export const SUBMISSION_REQUIREMENT_OPTIONS = [
  { key: "requireRepoUrl", label: "Repository URL" },
  { key: "requireDemoUrl", label: "Live Demo URL" },
  { key: "requireVideoUrl", label: "Demo Video URL" },
  { key: "requirePitchDeck", label: "Pitch Deck / Deliverable File" },
];

export function normalizeRoundSubmissionRequirements(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_ROUND_SUBMISSION_REQUIREMENTS };
  }
  return {
    requireRepoUrl:
      typeof raw.requireRepoUrl === "boolean"
        ? raw.requireRepoUrl
        : DEFAULT_ROUND_SUBMISSION_REQUIREMENTS.requireRepoUrl,
    requireDemoUrl:
      typeof raw.requireDemoUrl === "boolean"
        ? raw.requireDemoUrl
        : DEFAULT_ROUND_SUBMISSION_REQUIREMENTS.requireDemoUrl,
    requireVideoUrl:
      typeof raw.requireVideoUrl === "boolean"
        ? raw.requireVideoUrl
        : DEFAULT_ROUND_SUBMISSION_REQUIREMENTS.requireVideoUrl,
    requirePitchDeck:
      typeof raw.requirePitchDeck === "boolean"
        ? raw.requirePitchDeck
        : DEFAULT_ROUND_SUBMISSION_REQUIREMENTS.requirePitchDeck,
  };
}

/**
 * Derive active submission field requirements for the selected round on EventSubmit.
 * - General submission (no round selected): file upload remains required, links optional.
 * - Selected round with explicit `submissionRequirements`: honor its four boolean flags.
 * - Selected round with no `submissionRequirements` metadata: treat all four as optional.
 */
export function getEffectiveSubmissionRequirements(selectedRound) {
  if (!selectedRound) {
    return {
      requireRepoUrl: false,
      requireDemoUrl: false,
      requireVideoUrl: false,
      requirePitchDeck: true,
    };
  }

  const reqs = selectedRound.submissionRequirements;
  if (!reqs || typeof reqs !== "object") {
    return {
      requireRepoUrl: false,
      requireDemoUrl: false,
      requireVideoUrl: false,
      requirePitchDeck: false,
    };
  }

  return {
    requireRepoUrl: Boolean(reqs.requireRepoUrl),
    requireDemoUrl: Boolean(reqs.requireDemoUrl),
    requireVideoUrl: Boolean(reqs.requireVideoUrl),
    requirePitchDeck: Boolean(reqs.requirePitchDeck),
  };
}

export function validateSubmissionDeliverables(
  requirements,
  { projectTitle, projectDescription, repoUrl, demoUrl, videoUrl, selectedFile }
) {
  if (!projectTitle?.trim() || !projectDescription?.trim()) {
    return { valid: false, message: "Project title and description are required." };
  }

  const checks = [
    ["requireRepoUrl", repoUrl, "Code repository URL is required for this round."],
    ["requireDemoUrl", demoUrl, "Live demo URL is required for this round."],
    ["requireVideoUrl", videoUrl, "Demo video URL is required for this round."],
  ];

  for (const [flag, value, message] of checks) {
    if (requirements[flag] && !value?.trim()) {
      return { valid: false, message };
    }
  }

  if (requirements.requirePitchDeck && !selectedFile) {
    return {
      valid: false,
      message: "Please upload your project deliverable document/archive.",
    };
  }

  return { valid: true };
}
