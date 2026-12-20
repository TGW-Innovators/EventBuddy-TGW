import { test } from "node:test";
import assert from "node:assert/strict";
import { manageModalFocus } from "../src/components/ui/modalFocus.js";

function setup(count = 2) {
  const listeners = new Map();
  const doc = {
    body: { style: { overflow: "auto" } },
    defaultView: { getComputedStyle: () => ({ visibility: "visible" }) },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => {
      assert.equal(listeners.get(name), fn);
      listeners.delete(name);
    },
  };
  const control = () => ({
    isConnected: true, tabIndex: 0, matches: () => false,
    getClientRects: () => [1], focus() { doc.activeElement = this; },
  });
  const trigger = control();
  const items = Array.from({ length: count }, control);
  const dialog = { ...control(), querySelectorAll: () => items };
  trigger.focus();
  let closed = 0;
  const cleanup = manageModalFocus(dialog, () => closed++, doc);
  const key = (key, shiftKey = false) => {
    let prevented = false;
    listeners.get("keydown")({ key, shiftKey, preventDefault() { prevented = true; } });
    return prevented;
  };
  return { doc, trigger, items, dialog, cleanup, key, listeners, closed: () => closed };
}

test("initial focus enters the dialog and cleanup restores focus and scroll", () => {
  const s = setup();
  assert.equal(s.doc.activeElement, s.items[0]);
  assert.equal(s.doc.body.style.overflow, "hidden");
  s.cleanup();
  assert.equal(s.doc.activeElement, s.trigger);
  assert.equal(s.doc.body.style.overflow, "auto");
  assert.equal(s.listeners.size, 0);
});

test("Tab wraps last to first; Shift+Tab wraps first to last", () => {
  const s = setup();
  s.items[1].focus();
  assert.equal(s.key("Tab"), true);
  assert.equal(s.doc.activeElement, s.items[0]);
  assert.equal(s.key("Tab", true), true);
  assert.equal(s.doc.activeElement, s.items[1]);
  assert.equal(s.key("Tab", true), false);
  s.cleanup();
});

test("Escape invokes dismissal and cleanup restores the trigger", () => {
  const s = setup();
  assert.equal(s.key("Escape"), true);
  assert.equal(s.closed(), 1);
  s.cleanup();
  assert.equal(s.doc.activeElement, s.trigger);
});

test("empty dialog retains focus on its container", () => {
  const s = setup(0);
  assert.equal(s.doc.activeElement, s.dialog);
  assert.equal(s.key("Tab"), true);
  assert.equal(s.key("Tab", true), true);
  assert.equal(s.doc.activeElement, s.dialog);
  s.cleanup();
});

test("Tab skips disabled controls and recovers escaped focus", () => {
  const s = setup(3);
  s.items[0].matches = () => true;
  s.trigger.focus();
  assert.equal(s.key("Tab"), true);
  assert.equal(s.doc.activeElement, s.items[1]);
  s.cleanup();
});
