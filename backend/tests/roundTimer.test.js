const { test } = require("node:test");
const assert = require("node:assert/strict");
const { transition } = require("../socket/roundTimer");

test("resume credits elapsed pause time exactly once and reset restores the schedule", () => {
  const initial = { revision: 0, offsetMs: 0, pausedAt: null };
  const paused = transition(initial, "pause", undefined, 1000);
  assert.equal(transition(paused, "pause", undefined, 1500), null);
  const extended = transition(paused, "extend", 15, 2000);
  assert.deepEqual(extended, { revision: 2, offsetMs: 900000, pausedAt: 1000 });
  const resumed = transition(extended, "resume", undefined, 4000);
  assert.deepEqual(resumed, { revision: 3, offsetMs: 903000, pausedAt: null });
  assert.equal(transition(resumed, "resume", undefined, 5000), null);
  assert.deepEqual(transition(resumed, "reset"), { ...initial, revision: 4 });
});

test("unsupported commands and invalid extensions leave state unchanged", () => {
  const state = Object.freeze({ revision: 0, offsetMs: 0, pausedAt: null });
  for (const minutes of [undefined, -1, 0, 1.5, "15", 1441]) {
    assert.equal(transition(state, "extend", minutes, 1000), null);
  }
  assert.equal(transition(state, "start", 15, 1000), null);
});
