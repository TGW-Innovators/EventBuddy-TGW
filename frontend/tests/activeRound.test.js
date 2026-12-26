// Unit tests for the active round selection helpers (issue #197).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  selectActiveRound,
  getNoActiveRoundState,
  getNoActiveRoundMessage,
} from "../src/utils/activeRound.js";

const round = (status, overrides = {}) => ({
  _id: `${status}-${overrides.order ?? 1}`,
  name: `${status} round`,
  status,
  submissionDeadline: "2026-12-15T18:00:00.000Z",
  ...overrides,
});

describe("selectActiveRound", () => {
  test("returns null for zero rounds", () => {
    assert.equal(selectActiveRound([]), null);
  });

  test("returns null for missing or non-array input", () => {
    assert.equal(selectActiveRound(undefined), null);
    assert.equal(selectActiveRound(null), null);
    assert.equal(selectActiveRound({}), null);
  });

  test("returns the single active round", () => {
    const active = round("active");
    assert.equal(selectActiveRound([active]), active);
  });

  test("returns the active round even when it is not first", () => {
    const active = round("active", { order: 2 });
    assert.equal(selectActiveRound([round("completed"), active, round("upcoming", { order: 3 })]), active);
  });

  test("returns the first active round when multiple rounds are active", () => {
    const first = round("active", { order: 1 });
    const second = round("active", { order: 2 });
    assert.equal(selectActiveRound([round("completed"), first, second]), first);
  });

  test("does not fall back to the first round when every round is upcoming", () => {
    assert.equal(selectActiveRound([round("upcoming", { order: 1 }), round("upcoming", { order: 2 })]), null);
  });

  test("does not fall back to the first round when every round is completed", () => {
    assert.equal(selectActiveRound([round("completed", { order: 1 }), round("completed", { order: 2 })]), null);
  });

  test("does not fall back to the first round for completed and cancelled rounds", () => {
    assert.equal(selectActiveRound([round("cancelled"), round("completed", { order: 2 })]), null);
  });

  test("ignores null entries and rounds without a status", () => {
    const active = round("active");
    assert.equal(selectActiveRound([null, { _id: "x" }, active]), active);
    assert.equal(selectActiveRound([null, { _id: "x" }]), null);
  });
});

describe("getNoActiveRoundState", () => {
  test("reports 'none' when the event has no rounds", () => {
    assert.equal(getNoActiveRoundState([]), "none");
    assert.equal(getNoActiveRoundState(undefined), "none");
  });

  test("reports 'active' when any round is active", () => {
    assert.equal(getNoActiveRoundState([round("completed"), round("active", { order: 2 })]), "active");
  });

  test("reports 'upcoming' when no round is active and one is upcoming", () => {
    assert.equal(getNoActiveRoundState([round("completed"), round("upcoming", { order: 2 })]), "upcoming");
    assert.equal(getNoActiveRoundState([round("upcoming")]), "upcoming");
  });

  test("reports 'completed' when all rounds are completed or cancelled", () => {
    assert.equal(getNoActiveRoundState([round("completed"), round("cancelled", { order: 2 })]), "completed");
    assert.equal(getNoActiveRoundState([round("cancelled")]), "completed");
  });
});

describe("getNoActiveRoundMessage", () => {
  test("returns distinct messages for each no-active-round state", () => {
    assert.equal(getNoActiveRoundMessage("none"), "No active round");
    assert.match(getNoActiveRoundMessage("upcoming"), /upcoming/i);
    assert.match(getNoActiveRoundMessage("completed"), /finished/i);
  });

  test("falls back to the generic message for unknown states", () => {
    assert.equal(getNoActiveRoundMessage(undefined), "No active round");
    assert.equal(getNoActiveRoundMessage("active"), "No active round");
    assert.equal(getNoActiveRoundMessage("toString"), "No active round");
  });
});
