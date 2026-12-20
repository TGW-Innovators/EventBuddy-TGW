// Helpers for the live round countdown. Round documents store their cutoff in
// `submissionDeadline` (see backend/models/Round.js).

export const EMPTY_ROUND_REMAINING = Object.freeze({
  hours: 0,
  minutes: 0,
  seconds: 0,
  isEnded: false,
  totalSeconds: 0,
});

/**
 * Returns the round's submission deadline as epoch milliseconds, or null when
 * the round has no deadline or the value is not a valid date.
 */
export const getRoundDeadlineMs = (round) => {
  if (!round?.submissionDeadline) return null;
  const time = new Date(round.submissionDeadline).getTime();
  return Number.isFinite(time) ? time : null;
};

/**
 * Splits the time left until `deadlineMs` (plus any organizer extension) into
 * hours, minutes and seconds.
 */
export const getRoundRemaining = (deadlineMs, nowMs, extraSeconds = 0) => {
  const diff = Math.max(0, Math.floor((deadlineMs + extraSeconds * 1000 - nowMs) / 1000));

  if (diff <= 0) {
    return { hours: 0, minutes: 0, seconds: 0, isEnded: true, totalSeconds: 0 };
  }

  return {
    hours: Math.floor(diff / 3600),
    minutes: Math.floor((diff % 3600) / 60),
    seconds: diff % 60,
    isEnded: false,
    totalSeconds: diff,
  };
};

const ROUND_WARNING_SECONDS = new Set([900, 300, 60]);

/**
 * Records a warning once for a specific round, returning true only when it
 * should fire. Keep the map for the lifetime of the mounted live timer so
 * revisiting a round or editing its deadline does not repeat its warnings.
 */
export const markRoundWarning = (marksByRound, roundId, totalSeconds) => {
  if (!roundId || !ROUND_WARNING_SECONDS.has(totalSeconds)) return false;

  let marks = marksByRound.get(roundId);
  if (!marks) {
    marks = new Set();
    marksByRound.set(roundId, marks);
  }

  if (marks.has(totalSeconds)) return false;
  marks.add(totalSeconds);
  return true;
};

/** Return newly crossed warning marks, in countdown order. Expired rounds
 * do not issue stale warnings. Initial samples must be used as the baseline.
 */
export const collectRoundWarnings = (marksByRound, roundId, previousSeconds, currentSeconds) => {
  if (!Number.isFinite(previousSeconds) || !Number.isFinite(currentSeconds) || currentSeconds <= 0) return [];
  return [...ROUND_WARNING_SECONDS].filter(threshold =>
    previousSeconds > threshold && currentSeconds <= threshold &&
    markRoundWarning(marksByRound, roundId, threshold)
  );
};
