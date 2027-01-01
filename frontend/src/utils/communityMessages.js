import policy from "../../../shared/communityMessagePolicy.json" with { type: "json" };

export const DEFAULT_CHAT_PAGE_SIZE = 50;
export const EDIT_WINDOW_MINUTES = policy.editWindowMinutes;
export const MAX_MESSAGE_CONTENT_LENGTH = policy.maxContentLength;
export const DELETED_MESSAGE_PLACEHOLDER = policy.deletedPlaceholder;
const MODERATOR_ROLES = new Set(["admin", "organizer", "moderator"]);

function messageKey(message) {
  return message && message._id != null ? String(message._id) : null;
}

/**
 * Merges the initial (or refreshed) chronological page of messages with any
 * live messages that arrived for the same channel while the HTTP fetch was in flight.
 */
export function mergeInitialMessages(inFlightMessages = [], fetchedMessages = []) {
  const result = [];
  const seen = new Set();

  for (const msg of fetchedMessages || []) {
    const key = messageKey(msg);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    result.push(msg);
  }

  for (const msg of inFlightMessages || []) {
    const key = messageKey(msg);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    result.push(msg);
  }

  return result;
}

/**
 * Appends a single incoming REST or Socket.IO message if not already present by _id.
 */
export function mergeLiveMessage(existingMessages = [], incomingMessage) {
  if (!incomingMessage) return existingMessages;
  const incomingKey = messageKey(incomingMessage);
  if (
    incomingKey &&
    existingMessages.some((msg) => messageKey(msg) === incomingKey)
  ) {
    return existingMessages;
  }
  return [...existingMessages, incomingMessage];
}

/**
 * Returns true when a resolved message submission still matches the active
 * channel request and target community/channel.
 */
export function shouldApplySubmittedMessage({
  submittedMessage,
  requestId,
  currentRequestId,
  targetCommunityId,
  targetChannelId,
}) {
  if (!submittedMessage || requestId !== currentRequestId) {
    return false;
  }

  if (
    submittedMessage.channel &&
    targetChannelId &&
    submittedMessage.channel !== targetChannelId
  ) {
    return false;
  }

  if (
    submittedMessage.community &&
    targetCommunityId &&
    String(submittedMessage.community) !== String(targetCommunityId)
  ) {
    return false;
  }

  return true;
}

/**
 * Appends a submitted REST message only if it still belongs to the active
 * channel request context, deduplicating by _id.
 */
export function applySubmittedMessage(existingMessages = [], context) {
  if (!shouldApplySubmittedMessage(context)) {
    return existingMessages;
  }
  return mergeLiveMessage(existingMessages, context.submittedMessage);
}

/**
 * Prepends an older chronological page ahead of existing messages while removing duplicates.
 */
export function prependOlderMessages(existingMessages = [], olderMessages = []) {
  const prepended = [];
  const seen = new Set();

  for (const msg of olderMessages || []) {
    const key = messageKey(msg);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    prepended.push(msg);
  }

  const remaining = (existingMessages || []).filter((msg) => {
    const key = messageKey(msg);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return [...prepended, ...remaining];
}

/**
 * Updates reactions on the matching message without mutating the array.
 */
export function mergeMessageReaction(existingMessages = [], messageId, reactions) {
  if (messageId == null) return existingMessages;
  const targetId = String(messageId);
  return existingMessages.map((msg) =>
    messageKey(msg) === targetId ? { ...msg, reactions } : msg
  );
}

/**
 * Reconciles a live `message_updated` payload idempotently across messages and reply previews.
 */
export function mergeMessageUpdate(existingMessages = [], payload) {
  if (!payload || payload.messageId == null) return existingMessages;
  const targetId = String(payload.messageId);
  return existingMessages.map((msg) => {
    let next = msg;
    if (messageKey(msg) === targetId) {
      if (msg.deletedAt) return msg;
      next = { ...msg, content: payload.content, editedAt: payload.editedAt };
    }
    if (msg.replyTo && messageKey(msg.replyTo) === targetId && !msg.replyTo.deletedAt) {
      next = {
        ...next,
        replyTo: { ...msg.replyTo, content: payload.content },
      };
    }
    return next;
  });
}

/**
 * Reconciles a live `message_deleted` tombstone idempotently across messages and reply previews.
 */
export function mergeMessageDelete(existingMessages = [], payload) {
  if (!payload || payload.messageId == null) return existingMessages;
  const targetId = String(payload.messageId);
  return existingMessages.map((msg) => {
    let next = msg;
    if (messageKey(msg) === targetId) {
      next = {
        ...msg,
        content: "",
        attachments: [],
        reactions: [],
        deletedAt: payload.deletedAt,
        deletedByRole: payload.deletedByRole || msg.deletedByRole || null,
      };
    }
    if (msg.replyTo && messageKey(msg.replyTo) === targetId) {
      next = {
        ...next,
        replyTo: {
          ...msg.replyTo,
          content: "",
          deletedAt: payload.deletedAt,
        },
      };
    }
    return next;
  });
}

export function canEditMessage(message, userId, now = Date.now()) {
  if (!message || message.deletedAt || !userId) return false;
  const senderId = message.sender?._id || message.sender;
  if (!senderId || String(senderId) !== String(userId)) return false;
  if (typeof EDIT_WINDOW_MINUTES === "number" && EDIT_WINDOW_MINUTES > 0 && message.createdAt) {
    return now - new Date(message.createdAt).getTime() <= EDIT_WINDOW_MINUTES * 60 * 1000;
  }
  return true;
}

export function canDeleteMessage(message, userId, userRole, isOrganizer = false) {
  if (!message || message.deletedAt || !userId) return false;
  const senderId = message.sender?._id || message.sender;
  if (senderId && String(senderId) === String(userId)) return true;
  return Boolean(isOrganizer || MODERATOR_ROLES.has(userRole));
}

/**
 * Returns true when the scroll container is near the bottom (or unavailable).
 */
export function isNearBottom(container, thresholdPx = 120) {
  if (!container) return true;
  const { scrollHeight = 0, scrollTop = 0, clientHeight = 0 } = container;
  return scrollHeight - scrollTop - clientHeight <= thresholdPx;
}
