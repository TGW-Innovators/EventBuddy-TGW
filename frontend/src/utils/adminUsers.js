export const ADMIN_USERS_PAGE_SIZE = 10;

export function mergeAdminUserPage(existing, incoming) {
  const current = Array.isArray(existing) ? existing : [];
  const next = Array.isArray(incoming) ? incoming : [];
  const seen = new Set(current.map((user) => user._id));
  return [...current, ...next.filter((user) => user && !seen.has(user._id))];
}

export function buildAdminUsersQuery({ page = 1, search = "", role = "" } = {}) {
  const params = { page, limit: ADMIN_USERS_PAGE_SIZE };
  const trimmedSearch = typeof search === "string" ? search.trim() : "";
  if (trimmedSearch) params.q = trimmedSearch;
  if (role) params.role = role;
  return params;
}
