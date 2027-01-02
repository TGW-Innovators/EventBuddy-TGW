import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import HeroScrollAnimation from "../src/components/HeroScrollAnimation.jsx";

const results = [];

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

async function main() {
  await scenario("HeroCounter clears active setInterval timers and disconnects IntersectionObservers on unmount", async ({ root }) => {
    const originalSetInterval = window.setInterval;
    const originalClearInterval = window.clearInterval;
    const originalIntersectionObserver = window.IntersectionObserver;

    const createdIntervals = new Set();
    const clearedIntervals = new Set();
    const observerRecords = [];

    window.setInterval = (fn, delay, ...args) => {
      const id = originalSetInterval.call(window, fn, delay, ...args);
      createdIntervals.add(id);
      return id;
    };

    window.clearInterval = (id) => {
      clearedIntervals.add(id);
      return originalClearInterval.call(window, id);
    };

    window.IntersectionObserver = class FakeIntersectionObserver {
      constructor(callback, options) {
        this.callback = callback;
        this.options = options;
        this.observed = [];
        this.disconnected = false;
        observerRecords.push(this);
      }
      observe(el) {
        this.observed.push(el);
      }
      unobserve() {}
      disconnect() {
        this.disconnected = true;
      }
    };

    try {
      flushSync(() =>
        root.render(
          React.createElement(
            MemoryRouter,
            { initialEntries: ["/"] },
            React.createElement(HeroScrollAnimation, {
              isAuthenticated: false,
              user: null,
              liveStats: { submissions: 100, events: 20, users: 500 },
            })
          )
        )
      );

      if (observerRecords.length !== 4) {
        throw new Error(`Expected 4 HeroCounter IntersectionObservers, got ${observerRecords.length}`);
      }

      // Trigger intersection on all 4 HeroCounter instances so each starts its interval
      for (const obs of observerRecords) {
        obs.callback([{ isIntersecting: true, target: obs.observed[0] }], obs);
      }

      if (createdIntervals.size !== 4) {
        throw new Error(`Expected 4 active HeroCounter intervals, got ${createdIntervals.size}`);
      }

      // Unmount before the 1800ms counter animation completes
      flushSync(() => root.unmount());

      for (const obs of observerRecords) {
        if (!obs.disconnected) {
          throw new Error("Expected IntersectionObserver.disconnect() to be called on unmount");
        }
      }

      for (const id of createdIntervals) {
        if (!clearedIntervals.has(id)) {
          throw new Error(`Expected clearInterval(${id}) to be called on unmount`);
        }
      }
    } finally {
      for (const id of createdIntervals) {
        originalClearInterval.call(window, id);
      }
      window.setInterval = originalSetInterval;
      window.clearInterval = originalClearInterval;
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  await scenario("HeroCounter disconnects IntersectionObserver cleanly when unmounted before intersecting", async ({ root }) => {
    const originalSetInterval = window.setInterval;
    const originalClearInterval = window.clearInterval;
    const originalIntersectionObserver = window.IntersectionObserver;

    let setIntervalCount = 0;
    let clearIntervalCount = 0;
    const observerRecords = [];

    window.setInterval = (fn, delay, ...args) => {
      setIntervalCount += 1;
      return originalSetInterval.call(window, fn, delay, ...args);
    };

    window.clearInterval = (id) => {
      clearIntervalCount += 1;
      return originalClearInterval.call(window, id);
    };

    window.IntersectionObserver = class FakeIntersectionObserver {
      constructor(callback) {
        this.callback = callback;
        this.disconnected = false;
        observerRecords.push(this);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        this.disconnected = true;
      }
    };

    try {
      flushSync(() =>
        root.render(
          React.createElement(
            MemoryRouter,
            { initialEntries: ["/"] },
            React.createElement(HeroScrollAnimation, {
              isAuthenticated: false,
              user: null,
            })
          )
        )
      );

      flushSync(() => root.unmount());

      if (observerRecords.length !== 4 || observerRecords.some((obs) => !obs.disconnected)) {
        throw new Error("Expected all 4 IntersectionObservers to disconnect on unmount");
      }
      if (setIntervalCount !== 0 || clearIntervalCount !== 0) {
        throw new Error(
          `Expected no interval creation/clearing before intersection, got set=${setIntervalCount}, clear=${clearIntervalCount}`
        );
      }
    } finally {
      window.setInterval = originalSetInterval;
      window.clearInterval = originalClearInterval;
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  const output = document.createElement("pre");
  output.id = "hero-counter-test-results";
  output.textContent = JSON.stringify(results);
  document.body.appendChild(output);
}

main();
