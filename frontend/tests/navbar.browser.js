import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import Navbar from "../src/components/layout/Navbar.jsx";
import { AuthContext } from "../src/context/AuthContext.jsx";

const results = [];

function LocationProbe() {
  const location = useLocation();
  return React.createElement(
    "div",
    { "data-testid": "location-probe" },
    `${location.pathname}${location.hash}`
  );
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeout = 3000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) {
      throw new Error("Timed out waiting for " + label);
    }
    await wait(10);
  }
}

async function scenario(name, run) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await run({ host, root });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: error?.stack || String(error) });
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}

function renderNavbar(root, { initialEntry = "/", onScrollToSection } = {}) {
  flushSync(() =>
    root.render(
      React.createElement(
        AuthContext.Provider,
        { value: { isAuthenticated: false, user: null, loading: false } },
        React.createElement(
          MemoryRouter,
          { initialEntries: [initialEntry] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: "*",
              element: React.createElement(
                React.Fragment,
                null,
                React.createElement(Navbar, { onScrollToSection }),
                React.createElement(LocationProbe)
              ),
            })
          )
        )
      )
    )
  );
}

async function main() {
await scenario("desktop navigation shows 'Events' (not 'Teams') and calls onScrollToSection('events')", async ({ host, root }) => {
  const calls = [];
  renderNavbar(root, { onScrollToSection: (id) => calls.push(id) });

  const desktopNav = host.querySelector("header nav");
  if (!desktopNav) throw new Error("Desktop <nav> not rendered");

  const buttons = Array.from(desktopNav.querySelectorAll("button"));
  const teamsBtn = buttons.find((b) => b.textContent.trim() === "Teams");
  if (teamsBtn) throw new Error("Unexpected 'Teams' label in desktop navigation");

  const eventsBtn = buttons.find((b) => b.textContent.trim() === "Events");
  if (!eventsBtn) throw new Error("Expected 'Events' button in desktop navigation");

  eventsBtn.click();
  if (calls.length !== 1 || calls[0] !== "events") {
    throw new Error(`Expected onScrollToSection('events'), got ${JSON.stringify(calls)}`);
  }
});

await scenario("clicking 'Events' scrolls to #events element when onScrollToSection is omitted", async ({ host, root }) => {
  const eventsSection = document.createElement("section");
  eventsSection.id = "events";
  let scrolledWith = null;
  eventsSection.scrollIntoView = (opts) => {
    scrolledWith = opts;
  };
  document.body.appendChild(eventsSection);

  try {
    renderNavbar(root);
    const desktopNav = host.querySelector("header nav");
    const eventsBtn = Array.from(desktopNav.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Events"
    );
    if (!eventsBtn) throw new Error("Expected 'Events' button in desktop navigation");

    eventsBtn.click();
    if (!scrolledWith || scrolledWith.behavior !== "smooth") {
      throw new Error(`Expected #events.scrollIntoView({ behavior: 'smooth' }), got ${JSON.stringify(scrolledWith)}`);
    }
  } finally {
    eventsSection.remove();
  }
});

await scenario("clicking 'Events' from another route navigates to /#events", async ({ host, root }) => {
  renderNavbar(root, { initialEntry: "/events" });
  const desktopNav = host.querySelector("header nav");
  const eventsBtn = Array.from(desktopNav.querySelectorAll("button")).find(
    (b) => b.textContent.trim() === "Events"
  );
  if (!eventsBtn) throw new Error("Expected 'Events' button in desktop navigation");

  eventsBtn.click();
  await waitFor(
    () => host.querySelector('[data-testid="location-probe"]')?.textContent === "/#events",
    "navigation to /#events"
  );
});

await scenario("mobile navigation drawer shows 'Events' (not 'Teams') and targets 'events'", async ({ host, root }) => {
  const calls = [];
  renderNavbar(root, { onScrollToSection: (id) => calls.push(id) });

  // Open mobile menu using the mobile toggle button inside the header
  const header = host.querySelector("header");
  const mobileToggle = Array.from(header.querySelectorAll("button")).find((btn) =>
    btn.className.includes("md:hidden")
  );
  if (!mobileToggle) throw new Error("Mobile menu toggle button not found");

  mobileToggle.click();

  await waitFor(() => header.querySelectorAll("nav").length >= 2, "mobile nav drawer to open");

  const mobileNav = header.querySelectorAll("nav")[1];
  const mobileButtons = Array.from(mobileNav.querySelectorAll("button"));
  const teamsBtn = mobileButtons.find((b) => b.textContent.trim() === "Teams");
  if (teamsBtn) throw new Error("Unexpected 'Teams' label in mobile navigation");

  const eventsBtn = mobileButtons.find((b) => b.textContent.trim() === "Events");
  if (!eventsBtn) throw new Error("Expected 'Events' button in mobile navigation");

  eventsBtn.click();
  if (calls.length !== 1 || calls[0] !== "events") {
    throw new Error(`Expected mobile click to call onScrollToSection('events'), got ${JSON.stringify(calls)}`);
  }
});

await scenario("mobile navigation drawer scrolls to #events after closing when onScrollToSection is omitted", async ({ host, root }) => {
  const eventsSection = document.createElement("section");
  eventsSection.id = "events";
  let scrolledWith = null;
  eventsSection.scrollIntoView = (opts) => {
    scrolledWith = opts;
  };
  document.body.appendChild(eventsSection);

  try {
    renderNavbar(root);
    const header = host.querySelector("header");
    const mobileToggle = Array.from(header.querySelectorAll("button")).find((btn) =>
      btn.className.includes("md:hidden")
    );
    if (!mobileToggle) throw new Error("Mobile menu toggle button not found");

    mobileToggle.click();
    await waitFor(() => header.querySelectorAll("nav").length >= 2, "mobile nav drawer to open");

    const mobileNav = header.querySelectorAll("nav")[1];
    const eventsBtn = Array.from(mobileNav.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Events"
    );
    if (!eventsBtn) throw new Error("Expected 'Events' button in mobile navigation");

    eventsBtn.click();
    await waitFor(
      () => scrolledWith && scrolledWith.behavior === "smooth",
      "mobile #events.scrollIntoView({ behavior: 'smooth' }) after drawer collapse"
    );
  } finally {
    eventsSection.remove();
  }
});

const output = document.createElement("pre");
output.id = "navbar-test-results";
output.textContent = JSON.stringify(results);
document.body.appendChild(output);
}

main();
