/**
 * State helpers for the event announcement feed (#196).
 *
 * The backend emits "announcement_live" with two kinds of payloads:
 * - Persisted announcements created through the REST API. They carry an `_id`
 *   and belong in the announcement history feed.
 * - Transient pushes sent with the "announcement_push" socket event. They have
 *   no `_id`, are never stored, and are shown only by LiveAnnouncementBanner.
 *
 * Audience filtering happens on the server: a socket only receives
 * announcements for the audience rooms (public, registered, shortlisted)
 * it was authorized to join.
 */

export const ANNOUNCEMENT_LIVE_EVENT = "announcement_live";
export const ANNOUNCEMENT_UPDATED_EVENT = "announcement_updated";
export const ANNOUNCEMENT_DELETED_EVENT = "announcement_deleted";

function idOf(value) {
  if (value == null) return null;
  if (typeof value === "object") {
    return value._id != null ? String(value._id) : null;
  }
  return String(value);
}

function toTime(value) {
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/**
 * Returns true when a live payload is a persisted announcement for this event,
 * so it belongs in the history feed. Transient banner-only pushes return false.
 */
export function isPersistedAnnouncementForEvent(announcement, eventId) {
  if (!announcement || typeof announcement !== "object") return false;
  if (idOf(announcement) === null) return false;

  const announcementEventId = idOf(announcement.event);
  if (
    announcementEventId !== null &&
    eventId != null &&
    announcementEventId !== String(eventId)
  ) {
    return false;
  }
  return true;
}

/**
 * Same order as GET /api/announcements/event/:eventId:
 * pinned announcements first, then newest first.
 */
export function compareAnnouncements(a, b) {
  const pinnedDiff = Number(!!b.isPinned) - Number(!!a.isPinned);
  if (pinnedDiff !== 0) return pinnedDiff;
  return toTime(b.createdAt) - toTime(a.createdAt);
}

/**
 * Adds a live announcement to the feed in pinned/newest-first order.
 * Returns the same array when the announcement is already present
 * (for example after a REST refresh), so duplicates are never shown.
 */
export function mergeLiveAnnouncement(current = [], announcement) {
  const key = idOf(announcement);
  if (key === null) return current;
  if (current.some((item) => idOf(item) === key)) return current;
  return [...current, announcement].sort(compareAnnouncements);
}

/**
 * Combines a fresh REST result with live announcements that arrived while the
 * request was in flight, so a slow fetch cannot drop them.
 */
export function mergeFetchedAnnouncements(fetched = [], liveArrivals = []) {
  let result = Array.isArray(fetched) ? [...fetched] : [];
  for (const announcement of liveArrivals || []) {
    result = mergeLiveAnnouncement(result, announcement);
  }
  return result;
}

/**
 * Applies a live update to the feed, replacing an existing announcement or
 * inserting it if the viewer just became eligible via an audience change.
 */
export function applyAnnouncementUpdate(current = [], updated) {
  const key = idOf(updated);
  if (key === null) return current;
  const list = Array.isArray(current) ? current : [];
  const exists = list.some((item) => idOf(item) === key);
  const next = exists
    ? list.map((item) => (idOf(item) === key ? updated : item))
    : [...list, updated];
  return next.sort(compareAnnouncements);
}

/**
 * Removes a deleted or newly unauthorized announcement from the feed.
 */
export function applyAnnouncementDelete(current = [], deleted) {
  const key = idOf(deleted);
  if (key === null) return current;
  const list = Array.isArray(current) ? current : [];
  const next = list.filter((item) => idOf(item) !== key);
  return next.length === list.length ? list : next;
}

/**
 * Subscribes to live announcement update and delete notifications for one event.
 */
export function subscribeToEventAnnouncementChanges(
  socket,
  eventId,
  { onUpdated, onDeleted } = {}
) {
  if (!socket || !eventId || eventId === "undefined") return () => {};

  const handleUpdated = (announcement) => {
    if (typeof onUpdated === "function" && isPersistedAnnouncementForEvent(announcement, eventId)) {
      onUpdated(announcement);
    }
  };

  const handleDeleted = (payload) => {
    if (typeof onDeleted === "function" && isPersistedAnnouncementForEvent(payload, eventId)) {
      onDeleted(payload);
    }
  };

  socket.on(ANNOUNCEMENT_UPDATED_EVENT, handleUpdated);
  socket.on(ANNOUNCEMENT_DELETED_EVENT, handleDeleted);
  return () => {
    socket.off(ANNOUNCEMENT_UPDATED_EVENT, handleUpdated);
    socket.off(ANNOUNCEMENT_DELETED_EVENT, handleDeleted);
  };
}

/**
 * Subscribes to live announcements for one event and calls onAnnouncement
 * only for persisted announcements of that event. Returns an unsubscribe
 * function for useEffect cleanup, so listeners never pile up on the shared socket.
 */
export function subscribeToEventAnnouncements(socket, eventId, onAnnouncement) {
  if (!socket || !eventId || eventId === "undefined") return () => {};

  const handleLiveAnnouncement = (announcement) => {
    if (isPersistedAnnouncementForEvent(announcement, eventId)) {
      onAnnouncement(announcement);
    }
  };

  socket.on(ANNOUNCEMENT_LIVE_EVENT, handleLiveAnnouncement);
  return () => {
    socket.off(ANNOUNCEMENT_LIVE_EVENT, handleLiveAnnouncement);
  };
}
