import api from "./api.js";

/**
 * Load the user's team-seeking profile and the event seekers list independently
 * so a failure in one request never hides or clears the other, and a null
 * teamRequest explicitly clears any prior event's request.
 */
export async function loadTeamMatchingData(
  eventId,
  { signal, page = 1, limit = 20, filters = {}, onMyRequest, onMyRequestError, onSeekers, onSeekersError }
) {
  const [myReqResult, seekersResult] = await Promise.allSettled([
    api.get(`/matching/event/${eventId}/my-request`, { signal, handleErrorLocally: true }),
    api.get(`/matching/event/${eventId}/seekers`, {
      params: { page, limit, ...filters },
      signal,
      handleErrorLocally: true,
    }),
  ]);

  if (signal?.aborted) return;

  if (myReqResult.status === "fulfilled" && myReqResult.value?.data?.success) {
    onMyRequest?.(myReqResult.value.data.teamRequest ?? null);
  } else {
    const err =
      myReqResult.status === "rejected"
        ? myReqResult.reason
        : new Error(myReqResult.value?.data?.message || "Failed to load your team-seeking profile.");
    onMyRequestError?.(err);
  }

  if (seekersResult.status === "fulfilled" && seekersResult.value?.data?.success && Array.isArray(seekersResult.value.data.seekers)) {
    onSeekers?.(seekersResult.value.data.seekers, seekersResult.value.data.pagination);
  } else {
    const err =
      seekersResult.status === "rejected"
        ? seekersResult.reason
        : new Error(seekersResult.value?.data?.message || "Failed to load active team seekers.");
    onSeekersError?.(err);
  }
}

export async function loadTeamSeekersPage(eventId, { page = 1, limit = 20, filters = {}, signal } = {}) {
  const response = await api.get(`/matching/event/${eventId}/seekers`, {
    params: { page, limit, ...filters },
    signal,
    handleErrorLocally: true,
  });
  return response.data;
}
