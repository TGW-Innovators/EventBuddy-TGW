import { AuthContext } from "../src/context/AuthContext.jsx";
import EventEdit from "../src/pages/EventEdit.jsx";
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import EventSubmit from "../src/pages/EventSubmit.jsx";
import api from "../src/services/api.js";

const results = [];
const DRAFT_KEY = "eventbuddy_draft_submission_event-1";
const savedDraft = {
  projectTitle: "NeuralScan",
  projectDescription: "Diagnostics",
  repoUrl: "",
  demoUrl: "",
  videoUrl: "",
  trackId: "",
  roundId: "round-1",
};
const originalAdapter = api.defaults.adapter;
const originalSetItem = Storage.prototype.setItem;

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(label + ": expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeout = 3000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error("Timed out waiting for " + label);
    await wait(10);
  }
}

async function scenario(name, run) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let mounted = true;
  localStorage.clear();
  globalThis.submissionTestToasts = [];
  try {
    await run({ host, root });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.stack || error) });
  } finally {
    if (mounted) flushSync(() => root.unmount());
    api.defaults.adapter = originalAdapter;
    Storage.prototype.setItem = originalSetItem;
    localStorage.clear();
    host.remove();
    delete globalThis.submissionTestToasts;
  }
}

function mountEventSubmit(root) {
  flushSync(() => root.render(
    React.createElement(
      MemoryRouter,
      { initialEntries: ["/submit/event-1"] },
      React.createElement(
        Routes,
        null,
        React.createElement(Route, { path: "/submit/:eventId", element: React.createElement(EventSubmit) })
      )
    )
  ));
}

function serveDetails({ rounds }) {
  api.defaults.adapter = async (config) => {
    if (config.url === "/events/event-1") {
      return { config, status: 200, data: { success: true, event: { _id: "event-1", title: "Demo" } }, headers: {} };
    }
    if (config.url === "/tracks/event/event-1") {
      return { config, status: 200, data: { success: true, tracks: [] }, headers: {} };
    }
    if (config.url === "/rounds/event/event-1") {
      if (rounds === "reject") throw new Error("rounds API unavailable");
      return { config, status: 200, data: rounds, headers: {} };
    }
    throw new Error("Unexpected request: " + config.url);
  };
}

const savedRound = () => JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}").roundId;
const readDraft = () => JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}");

const TEXT_FIELDS = {
  projectTitle: 'input[placeholder^="e.g. NeuralScan"]',
  projectDescription: "textarea",
  repoUrl: 'input[placeholder^="https://github.com"]',
  demoUrl: 'input[placeholder^="https://app."]',
  videoUrl: 'input[placeholder^="https://youtu.be"]',
};

// React ignores a plain .value assignment on controlled inputs.
function type(host, field, value) {
  const element = host.querySelector(TEXT_FIELDS[field]);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

const edits = {
  projectTitle: "NeuralScan v2",
  projectDescription: "Faster diagnostics",
  repoUrl: "https://github.com/org/repo",
  demoUrl: "https://app.example.dev",
  videoUrl: "https://youtu.be/demo",
};

async function mountAndEdit(host, root, rounds) {
  localStorage.setItem(DRAFT_KEY, JSON.stringify(savedDraft));
  serveDetails({ rounds });
  mountEventSubmit(root);
  await waitFor(() => host.textContent.includes("Submit Project Deliverable"), "form render");
  for (const [field, value] of Object.entries(edits)) type(host, field, value);
  await wait(120);
}

async function runAll() {
  await scenario("organizer filters each screening and review status independently", async ({ host, root }) => {
    const states = ["submitted", "screening_pending", "screening", "screened",
      "under_review", "shortlisted", "rejected", "winner"];
    const submissions = states.map(status => ({
      _id: status, status, projectTitle: "Project " + status, fileSize: 100,
      submittedAt: "2026-01-01T00:00:00Z", teamMembers: [],
    }));
    api.defaults.adapter = async config => ({
      config, status: 200, headers: {},
      data: { success: true, event: { title: "Demo", organizer: "owner" }, tracks: [], rounds: [],
        submissions, currentPage: 1, totalPages: 1, totalCount: submissions.length },
    });
    root.render(React.createElement(MemoryRouter, { initialEntries: ["/edit/demo"] },
      React.createElement(Routes, null, React.createElement(Route, {
        path: "/edit/:id",
        element: React.createElement(AuthContext.Provider, {
          value: { user: { id: "owner", role: "organizer" } },
        }, React.createElement(EventEdit)),
      }))));
    const buttons = () => [...host.querySelectorAll("button")];
    const tab = () => buttons().find(b => b.textContent.trim().startsWith("Submissions ("));
    await waitFor(tab, "submissions tab");
    tab().click();
    const titles = () => [...host.querySelectorAll("h3")].map(h => h.textContent)
      .filter(title => title.startsWith("Project "));
    await waitFor(() => titles().length === submissions.length, "all projects");
    for (const state of [...states, "all"]) {
      const label = state.replace("_", " ");
      const button = buttons().find(b => b.textContent.trim().toLowerCase() === label);
      if (!button) throw new Error("Missing filter: " + label);
      flushSync(() => button.click());
      equal(titles(), state === "all" ? submissions.map(s => s.projectTitle) : ["Project " + state], label);
      if (state.startsWith("screen")) {
        const select = host.querySelector("select[id^='evaluation-state-']");
        equal(select.value, state, "evaluation control reflects screening state");
        equal(select.selectedOptions[0].disabled, true, "screening is not a manual grade");
      }
    }
  });

  await scenario("rejected rounds request preserves the saved roundId in the draft", async ({ host, root }) => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(savedDraft));
    serveDetails({ rounds: "reject" });
    mountEventSubmit(root);
    await waitFor(() => host.textContent.includes("Submit Project Deliverable"), "form render");
    await wait(120);
    equal(savedRound(), "round-1", "saved roundId after failed rounds request");
  });

  await scenario("unsuccessful rounds response is not treated as an empty loaded list", async ({ host, root }) => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(savedDraft));
    serveDetails({ rounds: { success: false, rounds: [] } });
    mountEventSubmit(root);
    await waitFor(() => host.textContent.includes("Submit Project Deliverable"), "form render");
    await wait(120);
    equal(savedRound(), "round-1", "saved roundId after unsuccessful rounds response");
  });

  await scenario("successful empty rounds list still clears a stale roundId", async ({ host, root }) => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(savedDraft));
    serveDetails({ rounds: { success: true, rounds: [] } });
    mountEventSubmit(root);
    await waitFor(() => host.textContent.includes("Submit Project Deliverable"), "form render");
    await wait(120);
    equal(savedRound(), "", "stale roundId after successful empty rounds list");
  });

  await scenario("successful rounds list preserves a valid roundId", async ({ host, root }) => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(savedDraft));
    serveDetails({ rounds: { success: true, rounds: [{ _id: "round-1", name: "Qualifier" }] } });
    mountEventSubmit(root);
    await waitFor(() => host.textContent.includes("Submit Project Deliverable"), "form render");
    await wait(120);
    equal(savedRound(), "round-1", "valid roundId after successful rounds list");
  });

  const roundSelect = (host) => [...host.querySelectorAll("select")]
    .find((select) => select.textContent.includes("General Submission"));
  const optionLabels = (host) => [...roundSelect(host).options].map((option) => option.textContent);
  const mixedRounds = [
    { _id: "round-1", name: "Old", status: "completed" },
    { _id: "round-2", name: "Dropped", status: "cancelled" },
    { _id: "round-3", name: "Late", status: "active", submissionDeadline: "2000-01-01T00:00:00Z" },
    { _id: "round-4", name: "Now", status: "active" },
    { _id: "round-5", name: "Next", status: "upcoming" },
  ];

  await scenario("only rounds that accept submissions are offered", async ({ host, root }) => {
    serveDetails({ rounds: { success: true, rounds: mixedRounds } });
    mountEventSubmit(root);
    await waitFor(() => roundSelect(host), "round select");
    equal(optionLabels(host), ["General Submission / No Specific Round", "Now", "Next"], "options");
  });

  await scenario("a draft pointing to a closed round must be resolved before submit", async ({ host, root }) => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(savedDraft));
    serveDetails({ rounds: { success: true, rounds: mixedRounds } });
    mountEventSubmit(root);
    await waitFor(() => host.querySelector('[role="alert"]'), "closed round message");
    equal(roundSelect(host).value, "closed", "nothing is preselected");
    equal(savedRound(), "round-1", "draft keeps the choice until it is replaced");

    host.querySelector("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await wait(20);
    equal(
      globalThis.submissionTestToasts.at(-1)[0],
      '"Old" is closed. Choose another round or General Submission.',
      "submit is blocked"
    );

    const select = roundSelect(host);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, "");
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => !host.querySelector('[role="alert"]'), "message cleared");
    equal(savedRound(), "", "draft after choosing General Submission");
  });

  await scenario("edits are saved while the rounds request fails", async ({ host, root }) => {
    await mountAndEdit(host, root, "reject");
    equal(readDraft(), { ...savedDraft, ...edits }, "draft after editing");
  });

  await scenario("edits are saved after a successful rounds load", async ({ host, root }) => {
    await mountAndEdit(host, root, { success: true, rounds: [{ _id: "round-1", name: "Qualifier" }] });
    equal(readDraft(), { ...savedDraft, ...edits }, "draft after editing");
  });

  await scenario("edits and round choice come back once rounds recover", async ({ host, root }) => {
    await mountAndEdit(host, root, "reject");
    flushSync(() => root.unmount());

    const recovered = createRoot(host);
    try {
      serveDetails({ rounds: { success: true, rounds: [{ _id: "round-1", name: "Qualifier" }] } });
      mountEventSubmit(recovered);
      await waitFor(() => roundSelect(host), "round select");
      equal(host.querySelector(TEXT_FIELDS.projectTitle).value, edits.projectTitle, "restored title");
      equal(roundSelect(host).value, "round-1", "restored round");
      equal(readDraft(), { ...savedDraft, ...edits }, "draft after recovery");
    } finally {
      flushSync(() => recovered.unmount());
    }
  });

  const report = document.createElement("pre");
  report.id = "submission-rounds-test-results";
  report.textContent = encodeURIComponent(JSON.stringify(results));
  document.body.appendChild(report);
}

runAll().catch((error) => {
  const report = document.createElement("pre");
  report.id = "submission-rounds-test-results";
  report.textContent = encodeURIComponent(JSON.stringify([{ name: "runner", passed: false, error: String(error.stack || error) }]));
  document.body.appendChild(report);
});
