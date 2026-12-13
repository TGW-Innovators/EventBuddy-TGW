export const DEFAULT_CHAT_PAGE_SIZE = 50;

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
 * Returns true when the scroll container is near the bottom (or unavailable).
 */
export function isNearBottom(container, thresholdPx = 120) {
  if (!container) return true;
  const { scrollHeight = 0, scrollTop = 0, clientHeight = 0 } = container;
  return scrollHeight - scrollTop - clientHeight <= thresholdPx;
}
