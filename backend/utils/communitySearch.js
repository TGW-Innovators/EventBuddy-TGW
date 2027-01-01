const MAX_SEARCH_QUERY_LENGTH = 100;

/**
 * Validates and normalizes the channel message search query parameter.
 */
function validateSearchQuery(rawQuery) {
  if (typeof rawQuery !== "string") {
    return { valid: false, message: "Search query 'q' is required." };
  }

  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { valid: false, message: "Search query 'q' cannot be empty." };
  }

  if (trimmed.length > MAX_SEARCH_QUERY_LENGTH) {
    return {
      valid: false,
      message: `Search query 'q' cannot exceed ${MAX_SEARCH_QUERY_LENGTH} characters.`,
    };
  }

  return { valid: true, value: trimmed };
}

/**
 * Builds a channel-scoped MongoDB text search filter excluding tombstoned messages.
 */
function buildChannelSearchFilter({ communityId, channelId, query, cursor }) {
  const filter = {
    community: communityId,
    channel: channelId,
    deletedAt: null,
    $text: { $search: query },
  };

  if (cursor) {
    filter.createdAt = { $lte: cursor.createdAt };
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
    ];
  }

  return filter;
}

module.exports = {
  MAX_SEARCH_QUERY_LENGTH,
  validateSearchQuery,
  buildChannelSearchFilter,
};
