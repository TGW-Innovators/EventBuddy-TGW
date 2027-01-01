const policy = require("../../shared/communityMessagePolicy.json");

const EDIT_WINDOW_MINUTES = policy.editWindowMinutes;
const EDIT_WINDOW_MS =
  typeof EDIT_WINDOW_MINUTES === "number" && EDIT_WINDOW_MINUTES > 0
    ? EDIT_WINDOW_MINUTES * 60 * 1000
    : null;
const MAX_CONTENT_LENGTH = policy.maxContentLength;
const DELETED_PLACEHOLDER = policy.deletedPlaceholder;
const MODERATOR_ROLES = new Set(["admin", "organizer", "moderator"]);

function isModeratorRole(role) {
  return MODERATOR_ROLES.has(role);
}

/**
 * Validates edited message text against non-empty and max-length rules.
 */
function validateEditContent(rawContent) {
  if (typeof rawContent !== "string") {
    return { valid: false, message: "Message content must be a string." };
  }
  const trimmed = rawContent.trim();
  if (!trimmed) {
    return { valid: false, message: "Message content cannot be empty." };
  }
  if (trimmed.length > MAX_CONTENT_LENGTH) {
    return {
      valid: false,
      message: `Message content cannot exceed ${MAX_CONTENT_LENGTH} characters.`,
    };
  }
  return { valid: true, value: trimmed };
}

/**
 * Evaluates whether `userId` can edit `message` at `now`.
 */
function evaluateEditPermission(message, userId, now = Date.now()) {
  if (!message) {
    return { allowed: false, status: 404, message: "Message not found." };
  }
  if (message.deletedAt) {
    return {
      allowed: false,
      status: 409,
      message: "Deleted messages cannot be edited.",
    };
  }
  const senderId = message.sender?._id || message.sender;
  if (!senderId || String(senderId) !== String(userId)) {
    return {
      allowed: false,
      status: 403,
      message: "Forbidden: Only the original sender can edit this message.",
    };
  }
  if (EDIT_WINDOW_MS !== null && message.createdAt) {
    const elapsedMs = now - new Date(message.createdAt).getTime();
    if (elapsedMs > EDIT_WINDOW_MS) {
      return {
        allowed: false,
        status: 403,
        message: `Edit window expired (${EDIT_WINDOW_MINUTES} minutes after sending).`,
      };
    }
  }
  return { allowed: true };
}

/**
 * Evaluates whether `userId` with channel `role` can delete `message`.
 */
function evaluateDeletePermission(message, userId, role) {
  if (!message) {
    return { allowed: false, status: 404, message: "Message not found." };
  }
  if (message.deletedAt) {
    return {
      allowed: false,
      status: 409,
      message: "Message has already been deleted.",
    };
  }
  const senderId = message.sender?._id || message.sender;
  const isOwner = Boolean(senderId && String(senderId) === String(userId));
  if (!isOwner && !isModeratorRole(role)) {
    return {
      allowed: false,
      status: 403,
      message: "Forbidden: Only the sender or a channel moderator can delete this message.",
    };
  }
  return { allowed: true };
}

module.exports = {
  EDIT_WINDOW_MINUTES,
  EDIT_WINDOW_MS,
  MAX_CONTENT_LENGTH,
  DELETED_PLACEHOLDER,
  isModeratorRole,
  validateEditContent,
  evaluateEditPermission,
  evaluateDeletePermission,
};
