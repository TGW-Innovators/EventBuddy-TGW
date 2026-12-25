const DEFAULT_LIST_PAGE_SIZE = 20;
const MAX_LIST_PAGE_SIZE = 100;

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

module.exports = {
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  parsePaginationParam,
};
