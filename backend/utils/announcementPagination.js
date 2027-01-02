const { parsePaginationParam } = require("./pagination");

const DEFAULT_ANNOUNCEMENT_LIMIT = 20;
const MAX_ANNOUNCEMENT_LIMIT = 50;
const MAX_CURSOR_LENGTH = 256;
const INVALID_CURSOR = "Invalid pagination cursor.";

// `_id` breaks ties between announcements created in the same millisecond.
const ANNOUNCEMENT_SORT = { isPinned: -1, createdAt: -1, _id: -1 };

/**
 * A cursor holds the sort key of the last announcement on a page rather than an
 * offset, so announcements published or deleted between requests cannot shift
 * later pages.
 */
function encodeAnnouncementCursor({ isPinned, createdAt, _id }) {
  const payload = JSON.stringify({
    pinned: isPinned === true,
    createdAt: new Date(createdAt).toISOString(),
    id: String(_id),
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

function decodeAnnouncementCursor(raw) {
  if (
    typeof raw !== "string" ||
    raw.length > MAX_CURSOR_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(raw)
  ) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (
    typeof parsed?.pinned !== "boolean" ||
    typeof parsed.createdAt !== "string" ||
    typeof parsed.id !== "string" ||
    !/^[a-f0-9]{24}$/i.test(parsed.id)
  ) {
    return null;
  }

  const createdAt = new Date(parsed.createdAt);
  if (
    Number.isNaN(createdAt.getTime()) ||
    createdAt.toISOString() !== parsed.createdAt
  ) {
    return null;
  }
  return { pinned: parsed.pinned, createdAt, id: parsed.id };
}

/**
 * Parses `limit` and `cursor` query values.
 * Returns { limit, cursor } on success or { error } with a client-facing message.
 */
function parseAnnouncementPageQuery(query = {}) {
  const limit = parsePaginationParam(query.limit, "Limit", {
    defaultValue: DEFAULT_ANNOUNCEMENT_LIMIT,
    max: MAX_ANNOUNCEMENT_LIMIT,
  });
  if (limit.error) return { error: limit.error };

  if (query.cursor === undefined || query.cursor === "") {
    return { limit: limit.value, cursor: null };
  }
  const cursor = decodeAnnouncementCursor(query.cursor);
  if (!cursor) return { error: INVALID_CURSOR };
  return { limit: limit.value, cursor };
}

/**
 * Filter for announcements that sort after the cursor in ANNOUNCEMENT_SORT order.
 */
function announcementsAfterCursor(cursor) {
  if (!cursor) return {};

  const samePinGroup = cursor.pinned ? true : { $ne: true };
  const after = [
    { isPinned: samePinGroup, createdAt: { $lt: cursor.createdAt } },
    {
      isPinned: samePinGroup,
      createdAt: cursor.createdAt,
      _id: { $lt: cursor.id },
    },
  ];
  // Everything unpinned comes after every pinned announcement.
  if (cursor.pinned) after.push({ isPinned: { $ne: true } });
  return { $or: after };
}

/**
 * Splits a result fetched with `limit + 1` into one page and its continuation.
 */
function buildAnnouncementPage(rows, limit) {
  const hasMore = rows.length > limit;
  const announcements = hasMore ? rows.slice(0, limit) : rows;
  return {
    announcements,
    pagination: {
      limit,
      hasMore,
      nextCursor: hasMore
        ? encodeAnnouncementCursor(announcements[announcements.length - 1])
        : null,
    },
  };
}

module.exports = {
  ANNOUNCEMENT_SORT,
  DEFAULT_ANNOUNCEMENT_LIMIT,
  MAX_ANNOUNCEMENT_LIMIT,
  announcementsAfterCursor,
  buildAnnouncementPage,
  decodeAnnouncementCursor,
  encodeAnnouncementCursor,
  parseAnnouncementPageQuery,
};
