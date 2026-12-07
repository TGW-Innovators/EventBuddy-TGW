const SCREENING_STATES = new Set(["queued", "processing", "completed", "failed"]);

export const getScreeningState = (submission) => {
  const lifecycleState = submission?.screeningStatus;

  if (SCREENING_STATES.has(lifecycleState)) {
    return lifecycleState;
  }

  // Preserve sensible behavior for older API records created before the
  // dedicated screening lifecycle field was introduced.
  if (submission?.status === "screening_pending") return "queued";
  if (submission?.status === "screening") return "processing";
  if (submission?.status === "screened" || submission?.aiProcessedAt) {
    return "completed";
  }

  return "not_started";
};

export const isScreeningActive = (submission) => {
  const state = getScreeningState(submission);
  return state === "queued" || state === "processing";
};

export const isScreeningComplete = (submission) =>
  getScreeningState(submission) === "completed";

export const getScreeningCounts = (submissions = []) => {
  const counts = {
    queued: 0,
    processing: 0,
    completed: 0,
    failed: 0,
    active: 0,
  };

  for (const submission of submissions) {
    const state = getScreeningState(submission);
    if (Object.hasOwn(counts, state) && state !== "active") {
      counts[state] += 1;
    }
  }

  counts.active = counts.queued + counts.processing;
  return counts;
};
