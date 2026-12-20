function referenceId(reference) {
  const value = typeof reference === "string" ? reference : reference?._id;
  return typeof value === "string" && value.trim() ? value : null;
}

// Both lists are scoped to the same event. The API stores the actual
// submitter, who may be the registration leader or a teammate.
export function findRegistrationSubmission(registration, submissions) {
  const leaderId = referenceId(registration?.participant);
  if (!leaderId) return undefined;
  const participantIds = new Set([leaderId]);
  if (registration.registrationType === "team") {
    for (const member of registration.teamMembers || []) {
      const id = referenceId(member.user);
      if (id) participantIds.add(id);
    }
  }
  return submissions.find((submission) => {
    const submitterId = referenceId(submission?.participant);
    if (!submitterId || !participantIds.has(submitterId)) return false;
    const registrationEvent = referenceId(registration.event);
    const submissionEvent = referenceId(submission.event);
    return !registrationEvent || !submissionEvent || registrationEvent === submissionEvent;
  });
}
