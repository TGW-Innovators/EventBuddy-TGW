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

async function runAll() {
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
