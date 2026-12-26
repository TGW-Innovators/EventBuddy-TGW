// Keep lifecycle and inclusive date boundaries aligned with backend/routes/submissions.js.
export function getSubmissionClosedReason(event, now = new Date()) {
  if (!event) return "This event no longer exists.";
  if (!["published", "ongoing"].includes(event.status)) {
    return "This event is not accepting submissions.";
  }
  if (event.submissionDeadline && new Date(event.submissionDeadline) < now) {
    return "The submission deadline has passed.";
  }
  return null;
}
