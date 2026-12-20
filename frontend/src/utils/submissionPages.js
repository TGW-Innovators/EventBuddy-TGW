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

export async function loadMonitoringPage(api, eventId, page, previous) {
  const [reg, sub] = await Promise.allSettled([
    page === 1 ? api.get(`/registrations/event/${eventId}`) : Promise.resolve(null),
    api.get(`/submissions/event/${eventId}`, { params: { page, limit: SUBMISSION_PAGE_SIZE } }),
  ]);
  const result = { registrationFailed: false, submissionFailed: false };
  if (page === 1) {
    if (reg.status === "fulfilled" && reg.value?.data?.success && Array.isArray(reg.value.data.registrations)) {
      result.teams = reg.value.data.registrations;
    } else result.registrationFailed = true;
  }
  try {
    if (sub.status !== "fulfilled") throw sub.reason;
    const data = sub.value.data;
    result.rows = mergeSubmissionPage(previous, data);
    result.pagination = { currentPage: data.currentPage, totalPages: data.totalPages, totalCount: data.totalCount };
  } catch {
    result.submissionFailed = true;
  }
  return result;
}
