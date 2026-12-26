export const SCHEDULED_EMAIL_PAGE_SIZE = 10;

export function mergeScheduledEmailPage(existing, incoming) {
  const current = Array.isArray(existing) ? existing : [];
  const next = Array.isArray(incoming) ? incoming : [];
  const seen = new Set(current.map((email) => email._id));
  return [...current, ...next.filter((email) => email && !seen.has(email._id))];
}
