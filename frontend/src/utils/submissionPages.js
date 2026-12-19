export const SUBMISSION_PAGE_SIZE = 20;
export function mergeSubmissionPage(previous, data) {
  if (!data.success || !Array.isArray(data.submissions) ||
      !Number.isInteger(data.currentPage) || data.currentPage < 1 ||
      !Number.isInteger(data.totalPages) || data.totalPages < 0 ||
      !Number.isInteger(data.totalCount) || data.totalCount < 0) {
    throw new Error("Invalid submission pagination response");
  }
  const rows = new Map((data.currentPage === 1 ? [] : previous).map(row => [row._id, row]));
  for (const row of data.submissions) rows.set(row._id, row);
  return [...rows.values()];
}
