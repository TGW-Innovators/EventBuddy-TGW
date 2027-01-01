import policy from "../../../shared/customRecipientPolicy.json" with { type: "json" };
import { formatLocalDateTime } from "./eventDateInputs.js";

export const EMPTY_EMAIL_FORM = {
  subject: "",
  htmlContent: "",
  targetAudience: "all_registered",
  customEmails: "",
  scheduledAt: "",
};

const EDIT_LOCKED_REASONS = {
  sending: "Being sent, too late to edit",
  sent: "Already sent, cannot be edited",
  failed: "Sending was attempted, cannot be edited",
  cancelled: "Cancelled, cannot be edited",
  no_recipients: "Already processed, cannot be edited",
};

// Keep aligned with editScheduledEmail in backend/utils/scheduledEmailDispatcher.js.
export function getEditLockedReason(email) {
  if (email.status === "scheduled" && !email.processingLeaseUntil) return null;
  return EDIT_LOCKED_REASONS[email.status] || EDIT_LOCKED_REASONS.sending;
}

export const MAX_CUSTOM_RECIPIENTS = policy.maxRecipients;
const EMAIL_REGEX = new RegExp(policy.emailPattern);

export function parseCustomRecipients(text) {
  const seen = new Set();
  const recipients = [];
  for (const raw of String(text || "").split(",")) {
    const email = raw.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    recipients.push({ email, name: "" });
  }
  return recipients;
}

export function validateCustomRecipients(recipients) {
  if (!Array.isArray(recipients) || recipients.length === 0) {
    return "Please provide at least one custom recipient email.";
  }

  const invalid = recipients
    .map((r) => (typeof r === "string" ? r : r?.email || "").trim())
    .filter((email) => !email || !EMAIL_REGEX.test(email));

  if (invalid.length > 0) {
    const preview = invalid.slice(0, 5).join(", ");
    const suffix = invalid.length > 5 ? ` (and ${invalid.length - 5} more)` : "";
    return `Invalid email address(es): ${preview}${suffix}`;
  }

  if (recipients.length > MAX_CUSTOM_RECIPIENTS) {
    return `Custom recipients cannot exceed ${MAX_CUSTOM_RECIPIENTS} addresses.`;
  }

  return null;
}

export function toEmailForm(email) {
  return {
    subject: email.subject,
    htmlContent: email.htmlContent,
    targetAudience: email.targetAudience,
    customEmails: (email.customRecipients || [])
      .map((recipient) => recipient?.email)
      .filter(Boolean)
      .join(", "),
    scheduledAt: formatLocalDateTime(email.scheduledAt),
  };
}

export function toEmailPayload(form) {
  const payload = {
    subject: form.subject.trim(),
    htmlContent: form.htmlContent.trim(),
    targetAudience: form.targetAudience,
    // A datetime-local value has no zone. Resolve it here, not in the server's zone.
    scheduledAt: new Date(form.scheduledAt),
  };
  if (form.targetAudience === "custom") {
    payload.customRecipients = parseCustomRecipients(form.customEmails);
  }
  return payload;
}

// Untouched fields stay out of the request. The input shows only minutes, so sending
// an untouched time back would drop its seconds and could move it at a DST change.
export function getEmailChanges(email, form) {
  const saved = toEmailForm(email);
  const payload = toEmailPayload(form);
  const changes = {};
  for (const field of ["subject", "htmlContent", "scheduledAt"]) {
    if (form[field] !== saved[field]) changes[field] = payload[field];
  }
  const isCustom = form.targetAudience === "custom";
  if (form.targetAudience !== saved.targetAudience || (isCustom && form.customEmails !== saved.customEmails)) {
    changes.targetAudience = payload.targetAudience;
    if (isCustom) changes.customRecipients = payload.customRecipients;
  }
  return changes;
}
