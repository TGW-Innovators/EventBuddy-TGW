import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import DualLiveTimer from "../src/components/live/DualLiveTimer.jsx";

const epoch = Date.parse("2026-12-15T12:00:00Z");
const messages = [
  "⚠️ 15 minutes remaining in current round!",
  "⚠️ 5 minutes remaining! Finalize your deliverables.",
  "🚨 1 MINUTE REMAINING!",
];
const results = [];
function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(label + ": expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
  }
}

function scenario(name, run) {
  const original = {
    now: Date.now, setInterval: window.setInterval, clearInterval: window.clearInterval,
    audio: Object.getOwnPropertyDescriptor(window, "AudioContext"),
    visibility: Object.getOwnPropertyDescriptor(document, "visibilityState"),
    add: document.addEventListener, remove: document.removeEventListener,
  };
  let now = epoch, visibility = "visible", nextId = 0;
  const intervals = new Map(), registered = [], removed = [], cleared = [], sounds = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let mounted = true;
  globalThis.roundTestToasts = [];
  try {
    Date.now = () => now;
    // Fake scheduler: moving the clock never runs intermediate callbacks.
    window.setInterval = (callback, delay) => {
      const id = ++nextId;
      intervals.set(id, { callback, delay });
      return id;
    };
    window.clearInterval = id => { cleared.push(id); intervals.delete(id); };
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    document.addEventListener = function(type, listener, ...args) {
      if (type === "visibilitychange") registered.push(listener);
      return original.add.call(this, type, listener, ...args);
    };
    document.removeEventListener = function(type, listener, ...args) {
      if (type === "visibilitychange") removed.push(listener);
      return original.remove.call(this, type, listener, ...args);
    };
    Object.defineProperty(window, "AudioContext", { configurable: true, value: class {
      currentTime = 0;
      destination = {};
      createOscillator() {
        let frequency;
        return { frequency: { setValueAtTime: value => { frequency = value; } },
          connect() {}, start() { sounds.push(frequency); }, stop() {} };
      }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    } });
    const deadline = epoch + 905000;
    const render = (id = "round-a", end = deadline) => flushSync(() => root.render(
      // Issue #197: DualLiveTimer only counts down a round whose status is "active".
      React.createElement(DualLiveTimer, { activeRound: { _id: id, status: "active", submissionDeadline: new Date(end).toISOString() } })
    ));
    const tick = () => flushSync(() => {
      for (const { callback } of [...intervals.values()]) callback();
    });
    const visible = state => {
      visibility = state;
      flushSync(() => document.dispatchEvent(new Event("visibilitychange")));
    };
    const jump = seconds => { now += seconds * 1000; };
    const expectWarnings = indices => {
      equal(globalThis.roundTestToasts, indices.map(i => messages[i]), "toast messages");
      equal(sounds, indices.map(i => [587, 659, 880][i]), "chime frequencies");
    };
    const unmount = () => { flushSync(() => root.unmount()); mounted = false; };
    run({ render, tick, visible, jump, expectWarnings, unmount, intervals, registered, removed, cleared });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.stack || error) });
  } finally {
    if (mounted) flushSync(() => root.unmount());
    for (const listener of registered) original.remove.call(document, "visibilitychange", listener);
    Date.now = original.now;
    window.setInterval = original.setInterval;
    window.clearInterval = original.clearInterval;
    document.addEventListener = original.add;
    document.removeEventListener = original.remove;
    if (original.visibility) Object.defineProperty(document, "visibilityState", original.visibility);
    else delete document.visibilityState;
    if (original.audio) Object.defineProperty(window, "AudioContext", original.audio);
    else delete window.AudioContext;
    host.remove();
    delete globalThis.roundTestToasts;
  }
}

scenario("delayed interval crosses one threshold", ({ render, jump, tick, expectWarnings, intervals }) => {
  render();
  equal([...intervals.values()].map(i => i.delay), [1000], "round interval");
  jump(10);
  expectWarnings([]);
  tick();
  expectWarnings([0]);
});
scenario("one delayed interval crosses multiple thresholds", ({ render, jump, tick, expectWarnings }) => {
  render(); jump(850); expectWarnings([]); tick(); expectWarnings([0, 1, 2]);
});
scenario("background resume emits missed warnings without an interval tick", ({ render, visible, jump, expectWarnings }) => {
  render(); visible("hidden"); jump(850); visible("hidden"); expectWarnings([]);
  visible("visible"); expectWarnings([0, 1, 2]);
});
scenario("repeated callbacks and visibility events never duplicate notifications", ({ render, jump, tick, visible, expectWarnings }) => {
  render(); jump(10); tick(); expectWarnings([0]);
  tick(); visible("visible"); visible("visible"); jump(1); tick(); expectWarnings([0]);
  jump(600); visible("visible"); expectWarnings([0, 1]);
  tick(); visible("visible"); expectWarnings([0, 1]);
});
scenario("unmount clears the interval and removes the exact visibility listener", ({ render, jump, tick, visible, expectWarnings, unmount, intervals, registered, removed, cleared }) => {
  render();
  equal(intervals.size, 1, "active interval count");
  equal(registered.length, 1, "registered visibility listeners");
  const id = [...intervals.keys()][0];
  unmount();
  equal(cleared, [id], "cleared interval");
  equal(intervals.size, 0, "remaining intervals");
  equal(removed.length, 1, "removed listener count");
  equal(removed[0] === registered[0], true, "same listener identity");
  jump(850); tick(); visible("visible"); expectWarnings([]);
});

const report = document.createElement("pre");
report.id = "round-test-results";
report.textContent = encodeURIComponent(JSON.stringify(results));
document.body.appendChild(report);
