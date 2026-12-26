export const SUBMISSION_PAGE_SIZE = 20;
export function mergeSubmissionPage(previous, data) {
  return mergeRows(previous, data, "submissions");
}

function mergeRows(previous, data, field) {
  if (!data.success || !Array.isArray(data[field]) ||
      !Number.isInteger(data.currentPage) || data.currentPage < 1 ||
      !Number.isInteger(data.totalPages) || data.totalPages < 0 ||
      !Number.isInteger(data.totalCount) || data.totalCount < 0) {
    throw new Error("Invalid pagination response");
  }
  const rows = new Map((data.currentPage === 1 ? [] : previous).map(row => [row._id, row]));
  for (const row of data[field]) rows.set(row._id, row);
  return [...rows.values()];
}

export function monitoringComplete(registrations, submissions) {
  return [registrations, submissions].every(
    ({ currentPage, totalPages }) => currentPage > 0 && currentPage >= totalPages
  );
}

// A null page skips that endpoint, including when retrying the other list.
export async function loadMonitoringPage(api, eventId, {
  registrationPage = 1, submissionPage = 1, teams = [], submissions = [],
} = {}) {
  const result = { registrationFailed: false, submissionFailed: false };
  async function load(field, page, previous, rowsKey, paginationKey, failureKey) {
    if (page === null) return;
    try {
      const { data } = await api.get(`/${field}/event/${eventId}`, {
        params: { page, limit: SUBMISSION_PAGE_SIZE },
      });
      if (data.currentPage !== page) throw new Error("Unexpected page");
      result[rowsKey] = mergeRows(previous, data, field);
      const { currentPage, totalPages, totalCount } = data;
      result[paginationKey] = { currentPage, totalPages, totalCount };
    } catch {
      result[failureKey] = true;
    }
  }
  await Promise.all([
    load("registrations", registrationPage, teams, "teams", "registrationPagination", "registrationFailed"),
    load("submissions", submissionPage, submissions, "rows", "pagination", "submissionFailed"),
  ]);
  return result;
}
