import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  ANNOUNCEMENT_LIVE_EVENT,
  ANNOUNCEMENT_UPDATED_EVENT,
  ANNOUNCEMENT_DELETED_EVENT,
  applyAnnouncementDelete,
  applyAnnouncementUpdate,
  isPersistedAnnouncementForEvent,
  mergeLiveAnnouncement,
  mergeFetchedAnnouncements,
  subscribeToEventAnnouncements,
  subscribeToEventAnnouncementChanges,
  canEditAnnouncement,
  getAnnouncementEditValues,
  validateAnnouncementForm,
  getAnnouncementMutationErrorMessage,
} from "../src/utils/announcementFeed.js";

function createFakeSocket() {
  const listeners = new Map();
  return {
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
    },
    off(event, handler) {
      listeners.get(event)?.delete(handler);
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) || []) handler(payload);
    },
    listenerCount(event) {
      return listeners.get(event)?.size || 0;
    },
  };
}

const EVENT_ID = "event-1";

function announcement(id, { isPinned = false, createdAt, event = EVENT_ID } = {}) {
  return { _id: id, event, title: `Title ${id}`, isPinned, createdAt };
}

describe("Announcement feed live updates (#196)", () => {
  test("mergeLiveAnnouncement adds a new announcement in pinned, newest-first order", () => {
    const current = [
      announcement("pinned", { isPinned: true, createdAt: "2026-01-01T09:00:00Z" }),
      announcement("old", { createdAt: "2026-01-01T08:00:00Z" }),
    ];
    const incoming = announcement("new", { createdAt: "2026-01-01T10:00:00Z" });

    const merged = mergeLiveAnnouncement(current, incoming);
    assert.deepEqual(merged.map((a) => a._id), ["pinned", "new", "old"]);
    assert.notStrictEqual(merged, current);
  });

  test("a new pinned announcement goes above older pinned ones", () => {
    const current = [
      announcement("pinned-old", { isPinned: true, createdAt: "2026-01-01T09:00:00Z" }),
      announcement("normal", { createdAt: "2026-01-01T11:00:00Z" }),
    ];
    const incoming = announcement("pinned-new", { isPinned: true, createdAt: "2026-01-01T10:00:00Z" });

    const merged = mergeLiveAnnouncement(current, incoming);
    assert.deepEqual(merged.map((a) => a._id), ["pinned-new", "pinned-old", "normal"]);
  });

  test("duplicate delivery of the same announcement does not create a second entry", () => {
    const current = [announcement("a1", { createdAt: "2026-01-01T08:00:00Z" })];

    const merged = mergeLiveAnnouncement(current, { ...current[0] });
    assert.equal(merged.length, 1);
    assert.strictEqual(merged, current);
  });

  test("mergeFetchedAnnouncements keeps announcements that arrived during the fetch without duplicates", () => {
    const fetched = [announcement("a1", { createdAt: "2026-01-01T08:00:00Z" })];
    const liveArrivals = [
      announcement("a1", { createdAt: "2026-01-01T08:00:00Z" }),
      announcement("a2", { createdAt: "2026-01-01T09:00:00Z" }),
    ];

    const merged = mergeFetchedAnnouncements(fetched, liveArrivals);
    assert.deepEqual(merged.map((a) => a._id), ["a2", "a1"]);
  });

  test("transient banner pushes and other events' announcements are not added to the feed", () => {
    assert.equal(isPersistedAnnouncementForEvent({ title: "Banner only" }, EVENT_ID), false);
    assert.equal(isPersistedAnnouncementForEvent(announcement("x", { event: "event-2" }), EVENT_ID), false);
    assert.equal(isPersistedAnnouncementForEvent(null, EVENT_ID), false);
    assert.equal(isPersistedAnnouncementForEvent(announcement("ok"), EVENT_ID), true);
    assert.equal(
      isPersistedAnnouncementForEvent(announcement("populated", { event: { _id: EVENT_ID } }), EVENT_ID),
      true
    );
  });

  test("subscribeToEventAnnouncements delivers matching announcements and ignores the rest", () => {
    const socket = createFakeSocket();
    const received = [];
    subscribeToEventAnnouncements(socket, EVENT_ID, (a) => received.push(a._id));

    socket.emit(ANNOUNCEMENT_LIVE_EVENT, announcement("a1"));
    socket.emit(ANNOUNCEMENT_LIVE_EVENT, { title: "Banner only" });
    socket.emit(ANNOUNCEMENT_LIVE_EVENT, announcement("other", { event: "event-2" }));

    assert.deepEqual(received, ["a1"]);
  });

  test("unsubscribe removes the listener so nothing is delivered after unmount", () => {
    const socket = createFakeSocket();
    const received = [];
    const unsubscribe = subscribeToEventAnnouncements(socket, EVENT_ID, (a) => received.push(a._id));
    assert.equal(socket.listenerCount(ANNOUNCEMENT_LIVE_EVENT), 1);

    unsubscribe();
    assert.equal(socket.listenerCount(ANNOUNCEMENT_LIVE_EVENT), 0);

    socket.emit(ANNOUNCEMENT_LIVE_EVENT, announcement("late"));
    assert.deepEqual(received, []);
  });

  test("switching events leaves only the new event's listener active", () => {
    const socket = createFakeSocket();
    const received = [];
    const unsubscribeFirst = subscribeToEventAnnouncements(socket, "event-1", (a) => received.push(a._id));
    unsubscribeFirst();
    subscribeToEventAnnouncements(socket, "event-2", (a) => received.push(a._id));

    assert.equal(socket.listenerCount(ANNOUNCEMENT_LIVE_EVENT), 1);
    socket.emit(ANNOUNCEMENT_LIVE_EVENT, announcement("for-1", { event: "event-1" }));
    socket.emit(ANNOUNCEMENT_LIVE_EVENT, announcement("for-2", { event: "event-2" }));
    assert.deepEqual(received, ["for-2"]);
  });

  test("subscribeToEventAnnouncements is a safe no-op without a socket or event id", () => {
    const socket = createFakeSocket();
    assert.doesNotThrow(() => subscribeToEventAnnouncements(null, EVENT_ID, () => {})());
    subscribeToEventAnnouncements(socket, "undefined", () => {});
    assert.equal(socket.listenerCount(ANNOUNCEMENT_LIVE_EVENT), 0);
  });

  test("applyAnnouncementUpdate replaces existing items, re-sorts on pin changes, and inserts widened announcements", () => {
    const current = [
      announcement("a1", { isPinned: false, createdAt: "2026-01-01T08:00:00Z" }),
      announcement("a2", { isPinned: false, createdAt: "2026-01-01T09:00:00Z" }),
    ];

    const updated = applyAnnouncementUpdate(current, {
      ...current[0],
      title: "Pinned now",
      isPinned: true,
    });
    assert.deepEqual(updated.map((a) => a._id), ["a1", "a2"]);
    assert.equal(updated[0].title, "Pinned now");

    const widened = applyAnnouncementUpdate(
      updated,
      announcement("a3", { isPinned: false, createdAt: "2026-01-01T10:00:00Z" })
    );
    assert.deepEqual(widened.map((a) => a._id), ["a1", "a3", "a2"]);
  });

  test("applyAnnouncementDelete removes matching items and leaves array unchanged when missing", () => {
    const current = [
      announcement("a1", { createdAt: "2026-01-01T08:00:00Z" }),
      announcement("a2", { createdAt: "2026-01-01T09:00:00Z" }),
    ];

    assert.strictEqual(applyAnnouncementDelete(current, { _id: "missing", event: EVENT_ID }), current);
    const remaining = applyAnnouncementDelete(current, { _id: "a1", event: EVENT_ID });
    assert.deepEqual(remaining.map((a) => a._id), ["a2"]);
  });

  test("subscribeToEventAnnouncementChanges filters by event and cleans up listeners", () => {
    const socket = createFakeSocket();
    const updates = [];
    const deletes = [];
    const unsubscribe = subscribeToEventAnnouncementChanges(socket, EVENT_ID, {
      onUpdated: (a) => updates.push(a._id),
      onDeleted: (d) => deletes.push(d._id),
    });

    socket.emit(ANNOUNCEMENT_UPDATED_EVENT, announcement("u1"));
    socket.emit(ANNOUNCEMENT_UPDATED_EVENT, announcement("other", { event: "event-2" }));
    socket.emit(ANNOUNCEMENT_DELETED_EVENT, { _id: "d1", event: EVENT_ID });
    socket.emit(ANNOUNCEMENT_DELETED_EVENT, { _id: "other-d", event: "event-2" });

    assert.deepEqual(updates, ["u1"]);
    assert.deepEqual(deletes, ["d1"]);

    unsubscribe();
    assert.equal(socket.listenerCount(ANNOUNCEMENT_UPDATED_EVENT), 0);
    assert.equal(socket.listenerCount(ANNOUNCEMENT_DELETED_EVENT), 0);
  });
});


describe("Announcement edit helpers (#397)", () => {
  test("canEditAnnouncement allows admins on any announcement and organizers only on their own", () => {
    const owned = { _id: "a1", author: { _id: "org-1", name: "Alice" } };
    const other = { _id: "a2", author: { _id: "org-2", name: "Bob" } };

    assert.equal(
      canEditAnnouncement(owned, { isOrganizer: true, currentUser: { id: "org-1", role: "organizer" } }),
      true
    );
    assert.equal(
      canEditAnnouncement(other, { isOrganizer: true, currentUser: { id: "org-1", role: "organizer" } }),
      false
    );
    assert.equal(
      canEditAnnouncement(other, { isOrganizer: false, currentUser: { id: "admin-1", role: "admin" } }),
      true
    );
    assert.equal(
      canEditAnnouncement(owned, { isOrganizer: false, currentUser: { id: "part-1", role: "participant" } }),
      false
    );
    assert.equal(canEditAnnouncement(owned, { isOrganizer: true }), true);
    assert.equal(canEditAnnouncement(owned, { isOrganizer: false }), false);
  });

  test("getAnnouncementEditValues populates editable fields and normalizes invalid enum values", () => {
    const values = getAnnouncementEditValues({
      _id: "a1",
      title: "Schedule shift",
      body: "Demo starts at 4 PM",
      priority: "urgent",
      visibleTo: "shortlisted",
      isPinned: true,
    });
    assert.deepEqual(values, {
      title: "Schedule shift",
      body: "Demo starts at 4 PM",
      priority: "urgent",
      visibleTo: "shortlisted",
      isPinned: true,
    });

    const fallback = getAnnouncementEditValues({
      _id: "a2",
      title: "Note",
      body: "Details",
      priority: "unknown",
      visibleTo: "secret",
      isPinned: 0,
    });
    assert.deepEqual(fallback, {
      title: "Note",
      body: "Details",
      priority: "normal",
      visibleTo: "registered",
      isPinned: false,
    });
  });

  test("validateAnnouncementForm trims valid input and rejects missing or invalid fields", () => {
    const ok = validateAnnouncementForm({
      title: "  Updated Title  ",
      body: "  Updated Body  ",
      priority: "important",
      visibleTo: "all",
      isPinned: true,
    });
    assert.equal(ok.valid, true);
    assert.deepEqual(ok.payload, {
      title: "Updated Title",
      body: "Updated Body",
      priority: "important",
      visibleTo: "all",
      isPinned: true,
    });

    assert.equal(validateAnnouncementForm({ title: "   ", body: "Body" }).valid, false);
    assert.equal(validateAnnouncementForm({ title: "Title", body: "   " }).valid, false);
    assert.equal(validateAnnouncementForm({ title: "a".repeat(201), body: "Body" }).valid, false);
    assert.equal(validateAnnouncementForm({ title: "T", body: "B", priority: "critical" }).valid, false);
    assert.equal(validateAnnouncementForm({ title: "T", body: "B", visibleTo: "everyone" }).valid, false);
  });

  test("getAnnouncementMutationErrorMessage surfaces API error messages and status fallbacks", () => {
    assert.equal(
      getAnnouncementMutationErrorMessage({ response: { status: 400, data: { message: "Title too long" } } }),
      "Title too long"
    );
    assert.equal(
      getAnnouncementMutationErrorMessage({ response: { status: 403 } }),
      "Not authorized to update this announcement."
    );
    assert.equal(
      getAnnouncementMutationErrorMessage({ response: { status: 404 } }),
      "Announcement not found."
    );
    assert.equal(
      getAnnouncementMutationErrorMessage(new Error("network"), "Fallback"),
      "Fallback"
    );
  });

  test("REST update followed by live announcement_updated event reconciles without duplicates", () => {
    const initial = [
      { _id: "a1", event: EVENT_ID, title: "Old", body: "Old body", priority: "normal", visibleTo: "registered", isPinned: false, createdAt: "2026-01-01T08:00:00Z" },
      { _id: "a2", event: EVENT_ID, title: "Second", body: "Body 2", priority: "normal", visibleTo: "all", isPinned: false, createdAt: "2026-01-01T09:00:00Z" },
    ];
    const saved = { ...initial[0], title: "Corrected", isPinned: true };

    const afterRest = applyAnnouncementUpdate(initial, saved);
    const afterSocket = applyAnnouncementUpdate(afterRest, { ...saved });

    assert.deepEqual(afterSocket.map((a) => a._id), ["a1", "a2"]);
    assert.equal(afterSocket[0].title, "Corrected");
    assert.equal(afterSocket.length, 2);
  });
});
