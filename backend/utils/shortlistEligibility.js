const SHORTLIST_QUALIFYING_STATUSES = new Set(["shortlisted", "winner"]);

const isSubmissionShortlisted = (submission) => {
  if (!submission) return false;
  return (
    submission.shortlistStatus === "shortlisted" ||
    SHORTLIST_QUALIFYING_STATUSES.has(submission.status)
  );
};

/**
 * Transitions submission.status and synchronizes submission.shortlistStatus
 * consistently without contradictions:
 * - "shortlisted" or "winner" -> shortlistStatus = "shortlisted"
 * - "rejected" -> shortlistStatus = "rejected"
 * - other review/screening states -> shortlistStatus = "pending"
 * Returns transition metadata indicating whether shortlist eligibility was lost.
 */
const applySubmissionStatusTransition = (submission, nextStatus) => {
  const wasShortlisted = isSubmissionShortlisted(submission);
  submission.status = nextStatus;

  if (SHORTLIST_QUALIFYING_STATUSES.has(nextStatus)) {
    submission.shortlistStatus = "shortlisted";
  } else if (nextStatus === "rejected") {
    submission.shortlistStatus = "rejected";
  } else {
    submission.shortlistStatus = "pending";
  }

  const isNowShortlisted = isSubmissionShortlisted(submission);
  return {
    wasShortlisted,
    isNowShortlisted,
    lostShortlist: wasShortlisted && !isNowShortlisted,
  };
};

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

module.exports = {
  SHORTLIST_QUALIFYING_STATUSES,
  isSubmissionShortlisted,
  applySubmissionStatusTransition,
  isEligibleForAiShortlist,
};
