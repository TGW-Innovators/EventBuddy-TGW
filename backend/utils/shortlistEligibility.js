const isEligibleForAiShortlist = (submission) => {
  if (!submission) return false;

  const hasCompletedScreening =
    submission.screeningStatus === "completed";

  const hasValidProcessedAt =
    submission.aiProcessedAt instanceof Date &&
    !Number.isNaN(submission.aiProcessedAt.getTime());

  const hasValidScore =
    typeof submission.aiScore === "number" &&
    Number.isFinite(submission.aiScore) &&
    submission.aiScore >= 0 &&
    submission.aiScore <= 100;

  return hasCompletedScreening && hasValidProcessedAt && hasValidScore;
};

module.exports = { isEligibleForAiShortlist };
