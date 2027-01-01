const policy = require("../../shared/customRecipientPolicy.json");
const { AppError } = require("./errorHandler");

const MAX_CUSTOM_RECIPIENTS = policy.maxRecipients;
const EMAIL_REGEX = new RegExp(policy.emailPattern);

/**
 * Returns true when `value` is a non-empty string matching the shared email pattern.
 */
function isValidEmail(value) {
  return typeof value === "string" && EMAIL_REGEX.test(value.trim().toLowerCase());
}

/**
 * Normalizes, deduplicates, and partitions custom recipients into valid and invalid entries.
 */
function normalizeCustomRecipients(customRecipients) {
  const seen = new Set();
  const recipients = [];
  const invalid = [];

  for (const entry of customRecipients) {
    const raw = typeof entry === "string" ? entry : entry?.email;
    const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";

    if (!email || !EMAIL_REGEX.test(email)) {
      invalid.push(typeof raw === "string" && raw.trim() ? raw.trim() : "(empty)");
      continue;
    }

    if (seen.has(email)) continue;
    seen.add(email);

    const name = typeof entry === "object" && entry !== null ? String(entry.name || "").trim() : "";
    recipients.push({ email, name });
  }

  return { recipients, invalid };
}

/**
 * Authoritatively validates custom recipients for scheduled email create/update routes.
 */
function validateCustomRecipients(customRecipients) {
  if (!Array.isArray(customRecipients) || customRecipients.length === 0) {
    throw new AppError("Custom recipients are required when target audience is 'custom'.", 400);
  }

  const { recipients, invalid } = normalizeCustomRecipients(customRecipients);

  if (invalid.length > 0) {
    const preview = invalid.slice(0, 5).join(", ");
    const suffix = invalid.length > 5 ? ` (and ${invalid.length - 5} more)` : "";
    throw new AppError(`Invalid custom recipient email(s): ${preview}${suffix}`, 400);
  }

  if (recipients.length === 0) {
    throw new AppError("Custom recipients are required when target audience is 'custom'.", 400);
  }

  if (recipients.length > MAX_CUSTOM_RECIPIENTS) {
    throw new AppError(`Custom recipients cannot exceed ${MAX_CUSTOM_RECIPIENTS} addresses.`, 400);
  }

  return recipients;
}

module.exports = {
  MAX_CUSTOM_RECIPIENTS,
  isValidEmail,
  normalizeCustomRecipients,
  validateCustomRecipients,
};
