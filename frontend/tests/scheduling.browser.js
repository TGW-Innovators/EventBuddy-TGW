import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import ResourceScheduler from "../src/components/features/ResourceScheduler.jsx";
import EventEdit from "../src/pages/EventEdit.jsx";
import { AuthContext } from "../src/context/AuthContext.jsx";
import api from "../src/services/api.js";

const results = [];
const originalAdapter = api.defaults.adapter;

const BASE_EVENT = {
  _id: "evt-1",
  title: "Hackathon Finals",
  organizer: { _id: "owner-1", name: "Alice" },
  status: "published",
  eventStart: "2026-12-30T04:00:00.000Z",
  eventEnd: "2026-12-31T18:00:00.000Z",
};

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

async function waitFor(check, label, timeout = 3000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function setInputValue(input, value) {
  const proto =
    input.tagName === "TEXTAREA"
      ? window.HTMLTextAreaElement.prototype
      : input.tagName === "SELECT"
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  flushSync(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function click(el) {
  flushSync(() => {
    el.click();
  });
}

function findButton(root, text) {
  const normalized = text.toLowerCase();
  return [...root.querySelectorAll("button")].find((btn) =>
    btn.textContent.toLowerCase().includes(normalized)
  );
}

function httpError(config, status, data) {
  const err = new Error(`Request failed with status code ${status}`);
  err.config = config;
  err.response = { status, data };
  return Promise.reject(err);
}

async function runScenario(name, fn) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await fn(container, root);
    results.push({ name, passed: true });
  } catch (err) {
    results.push({ name, passed: false, error: err?.message || String(err) });
  } finally {
    flushSync(() => root.unmount());
    container.remove();
    api.defaults.adapter = originalAdapter;
  }
}

async function main() {
  // 1. EventEdit Scheduling tab mounts ResourceScheduler and lists confirmed holds
  await runScenario("EventEdit Scheduling tab loads and displays confirmed reservations", async (container, root) => {
    api.defaults.adapter = async (config) => {
      if (config.method === "get" && config.url === "/events/evt-1") {
        return { config, status: 200, headers: {}, data: { success: true, event: BASE_EVENT } };
      }
      if (config.method === "get" && config.url === "/tracks/event/evt-1") {
        return { config, status: 200, headers: {}, data: { success: true, tracks: [] } };
      }
      if (config.method === "get" && config.url === "/scheduling/event/evt-1") {
        return {
          config,
          status: 200,
          headers: {},
          data: {
            success: true,
            reservations: [
              {
                _id: "res-1",
                venue: "main hall",
                start: "2026-12-30T05:00:00.000Z",
                end: "2026-12-30T07:00:00.000Z",
                speakers: ["dr. rao"],
                resources: ["projector-1"],
              },
            ],
          },
        };
      }
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    };

    flushSync(() => {
      root.render(
        React.createElement(
          AuthContext.Provider,
          { value: { user: { id: "owner-1", role: "organizer" }, isAuthenticated: true } },
          React.createElement(
            MemoryRouter,
            { initialEntries: ["/organizer/events/evt-1/edit"] },
            React.createElement(
              Routes,
              null,
              React.createElement(Route, {
                path: "/organizer/events/:id/edit",
                element: React.createElement(EventEdit),
              })
            )
          )
        )
      );
    });

    await waitFor(() => Boolean(findButton(container, "Scheduling")), "Scheduling tab button");
    click(findButton(container, "Scheduling"));
    await waitFor(
      () => Boolean(container.querySelector('[data-testid="scheduling-reservation-card"]')),
      "confirmed reservation card"
    );

    const cardText = container.querySelector('[data-testid="scheduling-reservation-card"]').textContent;
    assert(cardText.includes("Confirmed Hold"), "reservation card must label Confirmed Hold");
    assert(cardText.includes("main hall"), "reservation card must show venue");
    assert(cardText.includes("dr. rao"), "reservation card must show speaker");
    assert(cardText.includes("projector-1"), "reservation card must show resource");
  });

  // 2. Create reservation success sends strict timezone-aware payload and adds hold
  await runScenario("create reservation succeeds with explicit timezone offset and updates holds", async (container, root) => {
    let postedBody = null;
    api.defaults.adapter = async (config) => {
      if (config.method === "get") {
        return { config, status: 200, headers: {}, data: { success: true, reservations: [] } };
      }
      if (config.method === "post") {
        postedBody = JSON.parse(config.data);
        return {
          config,
          status: 201,
          headers: {},
          data: {
            success: true,
            reservation: {
              _id: "res-new",
              venue: "main hall",
              start: "2026-12-30T04:30:00.000Z",
              end: "2026-12-30T06:00:00.000Z",
              speakers: ["Dr. Rao"],
              resources: ["mic-a"],
            },
          },
        };
      }
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    };

    flushSync(() => {
      root.render(React.createElement(ResourceScheduler, { eventId: "evt-1", event: BASE_EVENT, canManage: true }));
    });
    await waitFor(() => container.textContent.includes("No reservations yet"), "empty list");

    setInputValue(container.querySelector('input[name="venue"]'), "Main Hall");
    setInputValue(container.querySelector('select[name="timezoneOffsetSelect"]'), "+05:30");
    setInputValue(container.querySelector('input[name="start"]'), "2026-12-30T10:00");
    setInputValue(container.querySelector('input[name="end"]'), "2026-12-30T11:30");
    setInputValue(container.querySelector('textarea[name="speakers"]'), "Dr. Rao");
    setInputValue(container.querySelector('textarea[name="resources"]'), "mic-a");

    click(findButton(container, "Reserve Resources"));
    await waitFor(() => Boolean(container.querySelector('[data-testid="scheduling-reservation-card"]')), "created card");

    equal(postedBody, {
      start: "2026-12-30T10:00:00+05:30",
      end: "2026-12-30T11:30:00+05:30",
      venue: "Main Hall",
      speakers: ["Dr. Rao"],
      resources: ["mic-a"],
      alternativeVenues: [],
    }, "POST payload");

    const status = container.querySelector('[data-testid="scheduling-status"]');
    assert(status && status.textContent.includes("Confirmed hold created"), "confirmation message shown");
  });

  // 3. HTTP 409 conflict displays advisory alternatives and "Use This Slot" does not create a hold
  await runScenario("HTTP 409 conflict renders advisory alternatives distinct from confirmed holds and applies slot", async (container, root) => {
    api.defaults.adapter = async (config) => {
      if (config.method === "get") {
        return { config, status: 200, headers: {}, data: { success: true, reservations: [] } };
      }
      if (config.method === "post") {
        return httpError(config, 409, {
          success: false,
          message: "Resource unavailable",
          alternatives: [
            {
              venue: "hall b",
              start: "2026-12-30T06:00:00.000Z",
              end: "2026-12-30T07:30:00.000Z",
            },
          ],
        });
      }
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    };

    flushSync(() => {
      root.render(React.createElement(ResourceScheduler, { eventId: "evt-1", event: BASE_EVENT, canManage: true }));
    });
    await waitFor(() => container.textContent.includes("No reservations yet"), "empty list");

    setInputValue(container.querySelector('input[name="venue"]'), "hall a");
    setInputValue(container.querySelector('select[name="timezoneOffsetSelect"]'), "+05:30");
    setInputValue(container.querySelector('input[name="start"]'), "2026-12-30T10:00");
    setInputValue(container.querySelector('input[name="end"]'), "2026-12-30T11:30");

    click(findButton(container, "Reserve Resources"));
    await waitFor(() => Boolean(container.querySelector('[data-testid="scheduling-conflict"]')), "conflict panel");

    const conflictText = container.querySelector('[data-testid="scheduling-conflict"]').textContent;
    assert(conflictText.includes("No Hold Created"), "conflict explains no hold created");
    assert(conflictText.includes("advisory suggestions only"), "conflict explains advisory only");
    assert(conflictText.includes("Advisory · Not Held"), "alternative labeled Advisory · Not Held");
    assert(container.querySelectorAll('[data-testid="scheduling-reservation-card"]').length === 0, "no confirmed hold added");

    click(findButton(container, "Use This Slot"));
    equal(container.querySelector('input[name="venue"]').value, "hall b", "venue updated from suggestion");
    equal(container.querySelector('input[name="start"]').value, "2026-12-30T11:30", "start converted to +05:30");
    equal(container.querySelector('input[name="end"]').value, "2026-12-30T13:00", "end converted to +05:30");
    assert(
      container.querySelector('[data-testid="scheduling-status"]').textContent.includes("No hold exists yet"),
      "applying suggestion warns no hold exists yet"
    );
  });

  // 4. Client-side validation rejects missing timezone offset without calling API
  await runScenario("validation blocks submission without timezone offset or venue", async (container, root) => {
    let postCalls = 0;
    api.defaults.adapter = async (config) => {
      if (config.method === "get") {
        return { config, status: 200, headers: {}, data: { success: true, reservations: [] } };
      }
      postCalls++;
      throw new Error("Should not POST invalid booking");
    };

    flushSync(() => {
      root.render(React.createElement(ResourceScheduler, { eventId: "evt-1", event: BASE_EVENT, canManage: true }));
    });
    await waitFor(() => container.textContent.includes("No reservations yet"), "empty list");

    setInputValue(container.querySelector('select[name="timezoneOffsetSelect"]'), "");
    click(findButton(container, "Reserve Resources"));

    assert(postCalls === 0, "must not call POST when validation fails");
    assert(container.textContent.includes("Venue is required."), "venue error shown");
    assert(container.textContent.includes("Timezone offset is required"), "timezone error shown");
  });

  // 5. Permission failure (HTTP 403) renders restricted banner and disables booking
  await runScenario("HTTP 403 permission failure shows access restricted banner and disables form", async (container, root) => {
    api.defaults.adapter = async (config) => httpError(config, 403, { success: false, message: "Forbidden" });

    flushSync(() => {
      root.render(React.createElement(ResourceScheduler, { eventId: "evt-1", event: BASE_EVENT, canManage: true }));
    });
    await waitFor(() => Boolean(container.querySelector('[data-testid="scheduling-forbidden"]')), "forbidden banner");

    assert(
      container.querySelector('[data-testid="scheduling-forbidden"]').textContent.includes("Access Restricted"),
      "forbidden heading visible"
    );
    assert(findButton(container, "Reserve Resources").disabled === true, "submit button disabled on 403");
    assert(container.querySelector('input[name="venue"]').disabled === true, "venue input disabled on 403");
  });

  // 6. Release confirmation deletes reservation via API and removes it from list
  await runScenario("releasing a reservation requires inline confirmation and calls DELETE", async (container, root) => {
    let deleteUrl = null;
    api.defaults.adapter = async (config) => {
      if (config.method === "get") {
        return {
          config,
          status: 200,
          headers: {},
          data: {
            success: true,
            reservations: [
              {
                _id: "res-del",
                venue: "studio 2",
                start: "2026-12-30T05:00:00.000Z",
                end: "2026-12-30T06:00:00.000Z",
                speakers: [],
                resources: ["camera-1"],
              },
            ],
          },
        };
      }
      if (config.method === "delete") {
        deleteUrl = config.url;
        return { config, status: 200, headers: {}, data: { success: true } };
      }
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    };

    flushSync(() => {
      root.render(React.createElement(ResourceScheduler, { eventId: "evt-1", event: BASE_EVENT, canManage: true }));
    });
    await waitFor(() => Boolean(container.querySelector('[data-testid="scheduling-reservation-card"]')), "card");

    click(findButton(container, "Release"));
    assert(deleteUrl === null, "first click only opens inline confirmation");
    click(findButton(container, "Confirm"));
    await waitFor(() => container.querySelectorAll('[data-testid="scheduling-reservation-card"]').length === 0, "card removed");
    equal(deleteUrl, "/scheduling/event/evt-1/res-del", "DELETE url");
  });

  const pre = document.createElement("pre");
  pre.id = "scheduling-test-results";
  pre.textContent = encodeURIComponent(JSON.stringify(results));
  document.body.appendChild(pre);
}

main().catch((err) => {
  const errEl = document.getElementById("scheduling-test-error");
  if (errEl) errEl.textContent = encodeURIComponent(err?.stack || String(err));
});
