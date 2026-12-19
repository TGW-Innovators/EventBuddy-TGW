export const SUBMISSION_DRAFT_FIELDS = [
  "projectTitle",
  "projectDescription",
  "repoUrl",
  "demoUrl",
  "videoUrl",
  "trackId",
  "roundId",
];

export function getSubmissionDraftKey(eventId) {
  return `eventbuddy_draft_submission_${eventId}`;
}

export function createSubmissionDraft(values = {}) {
  return Object.fromEntries(
    SUBMISSION_DRAFT_FIELDS.map((field) => [
      field,
      typeof values?.[field] === "string" ? values[field] : "",
    ])
  );
}

export function parseSubmissionDraft(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return createSubmissionDraft(parsed);
  } catch {
    return null;
  }
}

export function loadSubmissionDraft(storage, eventId) {
  if (!storage || !eventId) return null;
  try {
    return parseSubmissionDraft(storage.getItem(getSubmissionDraftKey(eventId)));
  } catch {
    return null;
  }
}

export function saveSubmissionDraft(storage, eventId, values) {
  if (!storage || !eventId) return null;
  const draft = createSubmissionDraft(values);
  storage.setItem(getSubmissionDraftKey(eventId), JSON.stringify(draft));
  return draft;
}

export function clearSubmissionDraft(storage, eventId) {
  if (!storage || !eventId) return;
  storage.removeItem(getSubmissionDraftKey(eventId));
}

export function resolveRoundIdForDraft(roundId, rounds = []) {
  if (typeof roundId !== "string" || !roundId || !Array.isArray(rounds)) return "";
  return rounds.some((round) => round && String(round._id) === roundId) ? roundId : "";
}
