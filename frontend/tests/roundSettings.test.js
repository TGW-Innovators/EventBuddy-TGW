import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROUND_SETTINGS,
  normalizeRoundSettings,
} from "../src/utils/roundSettings.js";

test("a new round is public with automatic scheduling", () => {
  assert.deepEqual(normalizeRoundSettings(), {
    isPublic: true,
    schedulePaused: false,
  });
});

test("saved round settings are preserved", () => {
  for (const isPublic of [true, false]) {
    for (const schedulePaused of [true, false]) {
      assert.deepEqual(normalizeRoundSettings({ isPublic, schedulePaused }), {
        isPublic,
        schedulePaused,
      });
    }
  }
});

test("missing or null legacy values follow the backend defaults", () => {
  const defaults = { isPublic: true, schedulePaused: false };
  assert.deepEqual(normalizeRoundSettings(null), defaults);
  assert.deepEqual(normalizeRoundSettings({ name: "Legacy" }), defaults);
  assert.deepEqual(
    normalizeRoundSettings({ isPublic: null, schedulePaused: null }),
    defaults
  );
});

test("every setting describes its control and both badge states", () => {
  assert.deepEqual(
    ROUND_SETTINGS.map(({ name }) => name),
    ["isPublic", "schedulePaused"]
  );
  for (const setting of ROUND_SETTINGS) {
    assert.ok(setting.label);
    assert.ok(setting.help);
    assert.ok(setting.badges.on.text);
    assert.ok(setting.badges.off.text);
    assert.notEqual(setting.badges.on.text, setting.badges.off.text);
  }
});
