import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import EventDetail from "../src/pages/EventDetail.jsx";
import { AuthContext } from "../src/context/AuthContext.jsx";
import api from "../src/services/api.js";

const results = [];
const originalAdapter = api.defaults.adapter;

function LoginProbe() {
  const location = useLocation();
  return React.createElement(
    "div",
    { "data-testid": "login-route" },
    `${location.pathname}${location.search}`
  );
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
  globalThis.eventDetailGuestToasts = [];
  try {
    await run({ host, root });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: error?.stack || String(error) });
  } finally {
    api.defaults.adapter = originalAdapter;
    flushSync(() => root.unmount());
    host.remove();
  }
}

const baseEvent = {
  _id: "event-123",
  title: "Winter Hack",
  description: "Open source sprint",
  status: "published",
  mode: "online",
  allowSolo: true,
  allowTeam: false,
  organizer: { _id: "org-1", name: "Organizer" },
};

(async () => {
try {
await scenario("guest clicking Login to Register navigates to /login with redirect and does not POST registration", async ({ host, root }) => {
  const requests = [];
  api.defaults.adapter = async (config) => {
    requests.push({ method: (config.method || "get").toLowerCase(), url: config.url });
    if (config.url === "/events/event-123") {
      return { config, status: 200, data: { success: true, event: baseEvent }, headers: {} };
    }
    if (config.url === "/tracks/event/event-123") {
      return { config, status: 200, data: { success: true, tracks: [] }, headers: {} };
    }
    throw new Error(`Unexpected API request: ${config.method} ${config.url}`);
  };

  flushSync(() => {
    root.render(
      React.createElement(
        AuthContext.Provider,
        { value: { user: null, isAuthenticated: false } },
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/events/event-123"] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: "/events/:id", element: React.createElement(EventDetail) }),
            React.createElement(Route, { path: "/login", element: React.createElement(LoginProbe) })
          )
        )
      )
    );
  });

  await waitFor(
    () => Array.from(host.querySelectorAll("button")).some((btn) => btn.textContent?.includes("Login to Register")),
    "Login to Register button"
  );

  const guestBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("Login to Register")
  );
  if (!guestBtn) throw new Error("Guest Login to Register button not found");

  flushSync(() => {
    guestBtn.click();
  });

  await waitFor(
    () => host.querySelector('[data-testid="login-route"]')?.textContent === "/login?redirect=/events/event-123",
    "navigation to /login?redirect=/events/event-123"
  );

  const registrationPosts = requests.filter(
    (req) => req.method === "post" && String(req.url).includes("/registrations")
  );
  if (registrationPosts.length > 0) {
    throw new Error("Expected no registration POST while unauthenticated, got: " + JSON.stringify(registrationPosts));
  }
});

await scenario("guest on closed event sees closed message without Login to Register CTA", async ({ host, root }) => {
  const closedEvent = { ...baseEvent, status: "completed" };
  api.defaults.adapter = async (config) => {
    if (config.url === "/events/event-123") {
      return { config, status: 200, data: { success: true, event: closedEvent }, headers: {} };
    }
    if (config.url === "/tracks/event/event-123") {
      return { config, status: 200, data: { success: true, tracks: [] }, headers: {} };
    }
    throw new Error(`Unexpected API request: ${config.method} ${config.url}`);
  };

  flushSync(() => {
    root.render(
      React.createElement(
        AuthContext.Provider,
        { value: { user: null, isAuthenticated: false } },
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/events/event-123"] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: "/events/:id", element: React.createElement(EventDetail) }),
            React.createElement(Route, { path: "/login", element: React.createElement(LoginProbe) })
          )
        )
      )
    );
  });

  await waitFor(() => host.textContent?.includes("This event has ended."), "closed event message");

  const guestBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("Login to Register")
  );
  if (guestBtn) throw new Error("Did not expect Login to Register button when event registration is closed");
});

async function renderAsRegisteredParticipant(root, event) {
  api.defaults.adapter = async (config) => {
    const responses = {
      "/events/event-123": { success: true, event },
      "/tracks/event/event-123": { success: true, tracks: [] },
      "/rounds/event/event-123": { success: true, rounds: [] },
      "/registrations/check/event-123": { success: true, isRegistered: true },
    };
    if (!responses[config.url]) {
      throw new Error(`Unexpected API request: ${config.method} ${config.url}`);
    }
    return { config, status: 200, data: responses[config.url], headers: {} };
  };

  flushSync(() => {
    root.render(
      React.createElement(
        AuthContext.Provider,
        { value: { user: { id: "user-1", role: "participant" }, isAuthenticated: true } },
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/events/event-123"] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: "/events/:id", element: React.createElement(EventDetail) })
          )
        )
      )
    );
  });
}

const submitLink = (host) => host.querySelector('a[href="/participant/events/event-123/submit"]');

await scenario("registered participant sees Submit Project while submissions are open", async ({ host, root }) => {
  await renderAsRegisteredParticipant(root, { ...baseEvent, submissionDeadline: "2999-01-01T00:00:00.000Z" });
  await waitFor(() => submitLink(host), "Submit Project link");
});

await scenario("registered participant sees why submissions are closed instead of Submit Project", async ({ host, root }) => {
  await renderAsRegisteredParticipant(root, { ...baseEvent, submissionDeadline: "2000-01-01T00:00:00.000Z" });
  await waitFor(() => host.textContent?.includes("The submission deadline has passed."), "deadline message");
  if (submitLink(host)) throw new Error("Did not expect a Submit Project link after the deadline");
});

} catch (err) {
  results.push({ name: "bootstrap", passed: false, error: err?.stack || String(err) });
} finally {
  const output = document.createElement("pre");
  output.id = "event-detail-guest-test-results";
  output.textContent = encodeURIComponent(JSON.stringify(results));
  document.body.appendChild(output);
}
})();
