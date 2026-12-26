const DEFAULT_LIST_PAGE_SIZE = 20;
const MAX_LIST_PAGE_SIZE = 100;
const MAX_PAGINATION_OFFSET = 10000;

/**
 * Parses an optional pagination query value as a positive safe integer.
 * Returns { value } on success or { error } with a client-facing message.
 */
function parsePaginationParam(raw, name, { defaultValue, max } = {}) {
  if (raw === undefined || raw === "") return { value: defaultValue };

  const text = typeof raw === "string" ? raw.trim() : null;
  const value = text !== null && /^\d+$/.test(text) ? Number(text) : NaN;

  if (!Number.isSafeInteger(value) || value < 1) {
    return { error: `${name} must be a positive integer.` };
  }
  if (max !== undefined && value > max) {
    return { error: `${name} must not exceed ${max}.` };
  }
  return { value };
}

/**
 * Parses `page` and `limit` query values and enforces a safe upper bound on
 * the computed offset (`(page - 1) * limit <= maxOffset`).
 */
function parsePaginationQuery(
  query = {},
  {
    defaultLimit = DEFAULT_LIST_PAGE_SIZE,
    maxLimit = MAX_LIST_PAGE_SIZE,
    maxOffset = MAX_PAGINATION_OFFSET,
  } = {}
) {
  const pageParam = parsePaginationParam(query.page, "Page", { defaultValue: 1 });
  if (pageParam.error) return { error: pageParam.error };

  const limitParam = parsePaginationParam(query.limit, "Limit", {
    defaultValue: defaultLimit,
    max: maxLimit,
  });
  if (limitParam.error) return { error: limitParam.error };

  const page = pageParam.value;
  const limit = limitParam.value;
  const skip = (page - 1) * limit;

  if (!Number.isSafeInteger(skip) || skip > maxOffset) {
    return { error: `Requested page offset must not exceed ${maxOffset}.` };
  }

  return { page, limit, skip };
}

module.exports = {
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  MAX_PAGINATION_OFFSET,
  parsePaginationParam,
  parsePaginationQuery,
};
