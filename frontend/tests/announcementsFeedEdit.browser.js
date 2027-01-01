import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import AnnouncementsFeed from "../src/components/features/AnnouncementsFeed.jsx";

const results = [];

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      label + ": expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual)
    );
  }
}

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
  };
}

function waitFor(check, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      let value;
      try {
        value = check();
      } catch {
        value = false;
      }
      if (value) resolve(value);
      else if (Date.now() - started > 4000) reject(new Error("timed out waiting for " + label));
      else setTimeout(poll, 10);
    };
    poll();
  });
}

function setInputValue(el, value) {
  const proto =
    el.tagName === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : el.tagName === "SELECT"
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
  flushSync(() => {
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}

async function scenario(name, { initialAnnouncements, putImpl, isOrganizer, currentUser }, run) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const socket = createFakeSocket();
  globalThis.announcementTestState = {
    announcements: initialAnnouncements,
    puts: [],
    toasts: { success: [], error: [] },
    putImpl:
      putImpl ||
      (async (url, payload) => {
        const id = url.split("/").pop();
        const existing = initialAnnouncements.find((a) => a._id === id);
        return { data: { success: true, announcement: { ...existing, ...payload } } };
      }),
  };

  try {
    flushSync(() => {
      root.render(
        React.createElement(AnnouncementsFeed, {
          eventId: "event-1",
          isOrganizer,
          currentUser,
          socket,
        })
      );
    });
    await waitFor(
      () => !host.textContent.includes("Loading announcements..."),
      "initial announcements load"
    );
    await run({ host, socket });
    results.push({ name, passed: true });
  } catch (err) {
    results.push({ name, passed: false, error: err?.stack || String(err) });
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}

const baseAnnouncements = [
  {
    _id: "ann-1",
    event: "event-1",
    title: "Venue Update",
    body: "Main hall opens at 10 AM.",
    priority: "important",
    visibleTo: "shortlisted",
    isPinned: false,
    author: { _id: "org-1", name: "Nikitha" },
    createdAt: "2026-12-30T10:00:00Z",
  },
  {
    _id: "ann-2",
    event: "event-1",
    title: "Co-Organizer Note",
    body: "Check-in desk is at Gate B.",
    priority: "normal",
    visibleTo: "all",
    isPinned: false,
    author: { _id: "org-2", name: "Other Organizer" },
    createdAt: "2026-12-30T11:00:00Z",
  },
];

async function main() {
  // 1. Authorization visibility: participant sees no edit button; organizer sees edit only on own; admin sees edit on all
  await scenario(
    "hides edit actions for non-organizers",
    {
      initialAnnouncements: baseAnnouncements,
      isOrganizer: false,
      currentUser: { id: "user-9", role: "participant" },
    },
    async ({ host }) => {
      equal(host.querySelectorAll('button[aria-label="Edit announcement"]').length, 0, "participant edit buttons");
      equal(host.querySelector("form"), null, "participant should not see form");
    }
  );

  await scenario(
    "shows edit action only on owned announcements for organizers and all for admins",
    {
      initialAnnouncements: baseAnnouncements,
      isOrganizer: true,
      currentUser: { id: "org-1", role: "organizer" },
    },
    async ({ host }) => {
      equal(host.querySelectorAll('button[aria-label="Edit announcement"]').length, 1, "organizer edit buttons");
    }
  );

  await scenario(
    "allows admins to see edit action on every announcement",
    {
      initialAnnouncements: baseAnnouncements,
      isOrganizer: true,
      currentUser: { id: "admin-1", role: "admin" },
    },
    async ({ host }) => {
      equal(host.querySelectorAll('button[aria-label="Edit announcement"]').length, 2, "admin edit buttons");
    }
  );

  // 2. Edit populates fields and Cancel resets without calling PUT
  await scenario(
    "populates form on Edit and resets cleanly on Cancel without calling PUT",
    {
      initialAnnouncements: baseAnnouncements,
      isOrganizer: true,
      currentUser: { id: "org-1", role: "organizer" },
    },
    async ({ host }) => {
      const editBtn = host.querySelector('button[aria-label="Edit announcement"]');
      flushSync(() => editBtn.click());

      const titleInput = host.querySelector('input[placeholder="Announcement Title"]');
      const bodyInput = host.querySelector('textarea[placeholder="Write your message here..."]');
      const [prioritySelect, audienceSelect] = host.querySelectorAll("select");
      const pinCheckbox = host.querySelector('input[type="checkbox"]');

      equal(host.querySelector("h3").textContent, "Edit Announcement", "edit heading");
      equal(titleInput.value, "Venue Update", "populated title");
      equal(bodyInput.value, "Main hall opens at 10 AM.", "populated body");
      equal(prioritySelect.value, "important", "populated priority");
      equal(audienceSelect.value, "shortlisted", "populated audience");
      equal(pinCheckbox.checked, false, "populated pinned");

      setInputValue(titleInput, "Draft change");
      const cancelBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel");
      flushSync(() => cancelBtn.click());

      equal(host.querySelector("h3").textContent, "Post Announcement", "heading after cancel");
      equal(titleInput.value, "", "title cleared after cancel");
      equal(globalThis.announcementTestState.puts.length, 0, "no PUT called on cancel");
    }
  );

  // 3. Save submits PUT, updates feed, and reconciles live socket update without duplicates
  await scenario(
    "saves edits via PUT and reconciles live announcement_updated without duplicates",
    {
      initialAnnouncements: baseAnnouncements,
      isOrganizer: true,
      currentUser: { id: "org-1", role: "organizer" },
    },
    async ({ host, socket }) => {
      flushSync(() => host.querySelector('button[aria-label="Edit announcement"]').click());

      const titleInput = host.querySelector('input[placeholder="Announcement Title"]');
      const bodyInput = host.querySelector('textarea[placeholder="Write your message here..."]');
      const [prioritySelect, audienceSelect] = host.querySelectorAll("select");
      const pinCheckbox = host.querySelector('input[type="checkbox"]');

      setInputValue(titleInput, "  Venue Update (Revised)  ");
      setInputValue(bodyInput, "  Main hall opens at 10:30 AM.  ");
      setInputValue(prioritySelect, "urgent");
      setInputValue(audienceSelect, "all");
      flushSync(() => pinCheckbox.click());

      const saveBtn = host.querySelector('button[type="submit"]');
      flushSync(() => saveBtn.click());

      await waitFor(() => host.querySelector("h3").textContent === "Post Announcement", "exit edit mode after save");

      equal(globalThis.announcementTestState.puts.length, 1, "PUT call count");
      equal(globalThis.announcementTestState.puts[0].url, "/announcements/ann-1", "PUT url");
      equal(
        globalThis.announcementTestState.puts[0].payload,
        {
          title: "Venue Update (Revised)",
          body: "Main hall opens at 10:30 AM.",
          priority: "urgent",
          visibleTo: "all",
          isPinned: true,
        },
        "PUT payload"
      );

      // Simulate the matching live socket event arriving after REST save
      flushSync(() => {
        socket.emit("announcement_updated", {
          ...baseAnnouncements[0],
          title: "Venue Update (Revised)",
          body: "Main hall opens at 10:30 AM.",
          priority: "urgent",
          visibleTo: "all",
          isPinned: true,
        });
      });

      const titles = [...host.querySelectorAll("h4")].map((h) => h.textContent);
      equal(titles, ["Venue Update (Revised)", "Co-Organizer Note"], "updated order without duplicates");
    }
  );

  // 4. Validation and API failure states (403 authorization error) preserve edit mode and show alert
  await scenario(
    "validates required fields and surfaces API authorization failures without losing unsaved edits",
    {
      initialAnnouncements: baseAnnouncements,
      isOrganizer: true,
      currentUser: { id: "org-1", role: "organizer" },
      putImpl: async () => {
        const err = new Error("Forbidden");
        err.response = { status: 403, data: { message: "Not authorized to update this announcement." } };
        throw err;
      },
    },
    async ({ host }) => {
      flushSync(() => host.querySelector('button[aria-label="Edit announcement"]').click());

      const titleInput = host.querySelector('input[placeholder="Announcement Title"]');
      setInputValue(titleInput, "   ");
      flushSync(() => host.querySelector('button[type="submit"]').click());

      equal(globalThis.announcementTestState.puts.length, 0, "validation blocks PUT");
      equal(host.querySelector('[role="alert"]')?.textContent, "Title and body are required", "validation alert");

      setInputValue(titleInput, "Attempted Update");
      flushSync(() => host.querySelector('button[type="submit"]').click());

      await waitFor(
        () => host.querySelector('[role="alert"]')?.textContent === "Not authorized to update this announcement.",
        "403 error alert"
      );

      equal(host.querySelector("h3").textContent, "Edit Announcement", "stays in edit mode on API failure");
      equal(titleInput.value, "Attempted Update", "preserves unsaved title on API failure");
    }
  );

  const output = document.createElement("pre");
  output.id = "announcement-edit-test-results";
  output.textContent = encodeURIComponent(JSON.stringify(results));
  document.body.appendChild(output);
}

main();
