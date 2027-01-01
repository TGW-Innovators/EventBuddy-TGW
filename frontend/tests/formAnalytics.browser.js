import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import FormGenerator from "../src/pages/FormGenerator.jsx";
import api from "../src/services/api.js";
import "../src/index.css";

const fields = [
  { label: "Preferred workshop", type: "dropdown", options: ["Web development", "Data science", "Design"] },
  { label: "Areas of interest", type: "checkbox", options: ["Networking", "Hands-on practice", "Career advice"] },
  { label: "Email address", type: "email" },
  { label: "Feedback", type: "textarea" },
];
const survey = { _id: "form-a", title: "Workshop feedback", fields, formType: "feedback", targetAudience: "participants", isPublished: true, __v: 1 };
const archived = { ...survey, _id: "form-b", title: "Archived survey", isPublished: false, archivedAt: "2026-12-01" };
const makeAnalytics = (totalResponses) => ({
  success: true,
  totalResponses,
  fields: fields.map((field) => ({
    label: field.label, type: field.type, answeredCount: totalResponses,
    unansweredCount: 0, unmappedCount: 0,
    ...(field.options && { options: field.options.map((option, index) => ({ option, count: index === 0 ? totalResponses : index === 1 && field.type === "checkbox" ? totalResponses : 0 })) }),
  })),
});
const results = [];
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
const pending = [];
const requests = [];
const originalAdapter = api.defaults.adapter;
const ok = (config, data) => ({ config, data, status: 200, statusText: "OK", headers: {} });
api.defaults.adapter = (config) => {
  requests.push(config.url);
  if (config.url === "/forms/event/event-1") return Promise.resolve(ok(config, { success: true, forms: [survey, archived] }));
  if (config.url.endsWith("/analytics")) return new Promise((resolve, reject) => {
    pending.push({ config, resolve: (data) => resolve(ok(config, data)), reject: () => reject(Object.assign(new Error("Offline"), { config, response: { status: 503, data: {} } })) });
  });
  throw new Error("Unexpected API call: " + config.url);
};

function check(value, message) { if (!value) throw new Error(message); }
async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out: " + label);
}
function menu(title) {
  const row = [...host.querySelectorAll("tr")].find((tr) => tr.cells?.[0]?.textContent === title);
  return [...(row?.querySelectorAll("button") || [])].find((button) => button.textContent.trim() === "Analytics");
}
const panel = () => host.querySelector("#form-analytics");
const text = () => panel()?.textContent || "";
const click = (button) => flushSync(() => button.click());
const button = (label) => [...panel().querySelectorAll("button")].find((item) => item.textContent === label);
const request = (index) => waitFor(() => pending[index], "request " + index);

async function scenario(name, run) {
  try { await run(); results.push({ name, passed: true }); }
  catch (error) { results.push({ name, passed: false, error: String(error.stack || error) }); throw error; }
}

async function main() {
  const router = createMemoryRouter([{ path: "/organizer/events/:id/forms", element: React.createElement(FormGenerator) }], { initialEntries: ["/organizer/events/event-1/forms"] });
  flushSync(() => root.render(React.createElement(RouterProvider, { router })));
  await waitFor(() => menu(survey.title), "form list");

  await scenario("opens aggregate-only analytics and renders counts, zero choices, multi-select and private field summaries", async () => {
    click(menu(survey.title));
    const first = await request(0);
    check(first.config.url === "/forms/form-a/analytics", "wrong endpoint");
    check(panel().getAttribute("aria-busy") === "true", "missing loading status");
    first.resolve(makeAnalytics(8));
    await waitFor(() => text().includes("Total responses8"), "total responses");
    check(text().includes("Web development8 (100%)"), "missing choice distribution");
    check(text().includes("Design0 (0%)"), "zero-count option absent");
    check(text().includes("Hands-on practice8 (100%)"), "multi-select distribution missing");
    check(text().includes("Individual answers are not included"), "missing privacy note");
    check(requests.every((url) => !url.endsWith("/responses") && !url.endsWith("/export")), "analytics requested raw records");
  });

  if (new URLSearchParams(location.search).has("preview")) {
    panel().scrollIntoView({ block: "start" });
    return;
  }

  await scenario("refresh, switch to archived empty form and ignore stale responses", async () => {
    click(button("Refresh"));
    const stale = await request(1);
    click(menu(archived.title));
    const second = await request(2);
    check(stale.config.signal.aborted, "stale query not cancelled");
    check(second.config.url === "/forms/form-b/analytics", "archived analytics inaccessible");
    stale.resolve(makeAnalytics(99));
    second.resolve(makeAnalytics(0));
    await waitFor(() => text().includes("No responses submitted yet."), "empty archived result");
    check(text().includes("Archived form · retained responses"), "archived state not shown");
    check(text().includes("0 (0%)") && !text().includes("99 (100%)"), "empty/stale count incorrect");
  });

  await scenario("failed fetch shows accessible retry, then refreshes without retaining old data", async () => {
    click(button("Refresh"));
    (await request(3)).reject();
    await waitFor(() => panel().querySelector('[role="alert"]'), "accessible error");
    check(!text().includes("Total responses"), "stale data exposed after failure");
    click(button("Refresh"));
    (await request(4)).resolve(makeAnalytics(3));
    await waitFor(() => text().includes("Total responses3"), "retry result");
  });

  await scenario("close cancels outstanding request and hides the panel", async () => {
    click(button("Refresh"));
    const outstanding = await request(5);
    click(button("Close analytics"));
    check(outstanding.config.signal.aborted, "closing did not cancel request");
    outstanding.resolve(makeAnalytics(111));
    check(!panel(), "analytics was not closed");
    check(menu(archived.title).getAttribute("aria-expanded") === "false", "toggle state not reset");
    check(document.activeElement === menu(archived.title), "focus not restored to analytics trigger");
  });
}

main().catch((error) => {
  const output = document.createElement("pre");
  output.id = "form-analytics-test-error";
  output.textContent = encodeURIComponent(String(error.stack || error));
  document.body.appendChild(output);
}).finally(() => {
  if (new URLSearchParams(location.search).has("preview")) return;
  flushSync(() => root.unmount());
  api.defaults.adapter = originalAdapter;
  const output = document.createElement("pre");
  output.id = "form-analytics-test-results";
  output.textContent = encodeURIComponent(JSON.stringify(results));
  document.body.appendChild(output);
});
