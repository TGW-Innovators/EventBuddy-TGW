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
 * pinned announcements first, then newest first, with the id breaking ties.
 */
export function compareAnnouncements(a, b) {
  const pinnedDiff = Number(!!b.isPinned) - Number(!!a.isPinned);
  if (pinnedDiff !== 0) return pinnedDiff;
  const timeDiff = toTime(b.createdAt) - toTime(a.createdAt);
  if (timeDiff !== 0) return timeDiff;
  const aId = idOf(a) ?? "";
  const bId = idOf(b) ?? "";
  return aId === bId ? 0 : aId < bId ? 1 : -1;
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
 * Reads the cursor for the next page, or null when the history is complete.
 */
export function getNextAnnouncementCursor(data) {
  const pagination = data?.pagination;
  return pagination?.hasMore && pagination.nextCursor ? pagination.nextCursor : null;
}

/**
 * Adds a page of older announcements to the feed. Entries already shown win,
 * because live updates may have made them newer than the page, and ids deleted
 * while the request was in flight stay out.
 */
export function mergeOlderAnnouncements(current = [], older = [], deletedIds = new Set()) {
  const known = new Set(current.map(idOf));
  const added = (Array.isArray(older) ? older : []).filter((item) => {
    const key = idOf(item);
    return key !== null && !known.has(key) && !deletedIds.has(key);
  });
  return added.length === 0 ? current : [...current, ...added].sort(compareAnnouncements);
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

export const VALID_ANNOUNCEMENT_PRIORITIES = ["normal", "important", "urgent"];
export const VALID_ANNOUNCEMENT_AUDIENCES = ["all", "registered", "shortlisted"];
export const MAX_ANNOUNCEMENT_TITLE_LENGTH = 200;

export const DEFAULT_ANNOUNCEMENT_FORM = Object.freeze({
  title: "",
  body: "",
  priority: "normal",
  visibleTo: "registered",
  isPinned: false,
  sendEmail: false,
});

function userIdOf(user) {
  if (!user || typeof user !== "object") return null;
  if (user.id != null) return String(user.id);
  if (user._id != null) return String(user._id);
  return null;
}

/**
 * Mirrors the backend PUT/DELETE /api/announcements/:id authorization rule:
 * admins may manage any announcement, while organizers may manage only
 * announcements they authored.
 */
export function canEditAnnouncement(
  announcement,
  { isOrganizer = false, currentUser = null } = {}
) {
  if (!announcement || typeof announcement !== "object") return false;

  if (currentUser && typeof currentUser === "object") {
    if (currentUser.role === "admin") return true;
    if (!isOrganizer) return false;

    const authorId =
      idOf(announcement.author) ??
      (announcement.author && typeof announcement.author === "object" && announcement.author.id != null
        ? String(announcement.author.id)
        : null);
    const currentUserId = userIdOf(currentUser);
    if (authorId && currentUserId) {
      return authorId === currentUserId;
    }
    return true;
  }

  return Boolean(isOrganizer);
}

/**
 * Extracts editable form fields from an existing announcement, preserving
 * valid priority, audience, and pinned settings.
 */
export function getAnnouncementEditValues(announcement) {
  if (!announcement || typeof announcement !== "object") {
    return {
      title: DEFAULT_ANNOUNCEMENT_FORM.title,
      body: DEFAULT_ANNOUNCEMENT_FORM.body,
      priority: DEFAULT_ANNOUNCEMENT_FORM.priority,
      visibleTo: DEFAULT_ANNOUNCEMENT_FORM.visibleTo,
      isPinned: DEFAULT_ANNOUNCEMENT_FORM.isPinned,
    };
  }

  const priority = VALID_ANNOUNCEMENT_PRIORITIES.includes(announcement.priority)
    ? announcement.priority
    : DEFAULT_ANNOUNCEMENT_FORM.priority;
  const visibleTo = VALID_ANNOUNCEMENT_AUDIENCES.includes(announcement.visibleTo)
    ? announcement.visibleTo
    : DEFAULT_ANNOUNCEMENT_FORM.visibleTo;

  return {
    title: typeof announcement.title === "string" ? announcement.title : "",
    body: typeof announcement.body === "string" ? announcement.body : "",
    priority,
    visibleTo,
    isPinned: Boolean(announcement.isPinned),
  };
}

/**
 * Validates and normalizes announcement form values before create/update API calls.
 */
export function validateAnnouncementForm({
  title = "",
  body = "",
  priority = DEFAULT_ANNOUNCEMENT_FORM.priority,
  visibleTo = DEFAULT_ANNOUNCEMENT_FORM.visibleTo,
  isPinned = DEFAULT_ANNOUNCEMENT_FORM.isPinned,
} = {}) {
  const trimmedTitle = typeof title === "string" ? title.trim() : "";
  const trimmedBody = typeof body === "string" ? body.trim() : "";

  if (!trimmedTitle || !trimmedBody) {
    return { valid: false, error: "Title and body are required", payload: null };
  }
  if (trimmedTitle.length > MAX_ANNOUNCEMENT_TITLE_LENGTH) {
    return {
      valid: false,
      error: `Title cannot exceed ${MAX_ANNOUNCEMENT_TITLE_LENGTH} characters`,
      payload: null,
    };
  }
  if (!VALID_ANNOUNCEMENT_PRIORITIES.includes(priority)) {
    return { valid: false, error: "Invalid priority level", payload: null };
  }
  if (!VALID_ANNOUNCEMENT_AUDIENCES.includes(visibleTo)) {
    return { valid: false, error: "Invalid target audience", payload: null };
  }

  return {
    valid: true,
    error: null,
    payload: {
      title: trimmedTitle,
      body: trimmedBody,
      priority,
      visibleTo,
      isPinned: Boolean(isPinned),
    },
  };
}

/**
 * Extracts a user-facing error message from an Axios/API failure response.
 */
export function getAnnouncementMutationErrorMessage(
  error,
  fallbackMessage = "Failed to save announcement"
) {
  const apiMessage =
    error?.response?.data?.message || error?.response?.data?.error;
  if (typeof apiMessage === "string" && apiMessage.trim()) {
    return apiMessage.trim();
  }
  const status = error?.response?.status;
  if (status === 403) {
    return "Not authorized to update this announcement.";
  }
  if (status === 404) {
    return "Announcement not found.";
  }
  return fallbackMessage;
}
