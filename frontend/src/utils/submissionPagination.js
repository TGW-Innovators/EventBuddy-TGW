export const SUBMISSIONS_PAGE_SIZE = 10;

/**
 * Merges a newly fetched page of participant submissions into the existing list,
 * deduplicating by `_id` while preserving page order.
 */
export function mergePaginatedSubmissions(existing = [], incoming = []) {
  const safeExisting = Array.isArray(existing) ? existing : [];
  const safeIncoming = Array.isArray(incoming) ? incoming : [];
  const seen = new Set(safeExisting.map((item) => item?._id).filter(Boolean));
  const next = [...safeExisting];

  for (const item of safeIncoming) {
    if (!item || (item._id && seen.has(item._id))) continue;
    if (item._id) seen.add(item._id);
    next.push(item);
  }
  return next;
}

/**
 * Extracts normalized pagination state from a `GET /api/submissions/my-submissions` response.
 */
export function extractSubmissionsPagination(data, fallbackPage = 1, loadedCount = 0) {
  const items = Array.isArray(data?.submissions) ? data.submissions : [];
  const totalCount =
    typeof data?.totalCount === "number" ? data.totalCount : loadedCount || items.length;
  const currentPage =
    typeof data?.currentPage === "number" ? data.currentPage : fallbackPage;
  const hasMore = Boolean(data?.hasMore);

  return {
    items,
    totalCount,
    currentPage,
    hasMore,
  };
}
