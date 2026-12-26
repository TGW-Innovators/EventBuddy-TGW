// Component-level regression tests for issue #197: the Active Round Countdown
// must only count down an active round, and must show an explicit
// no-active-round state otherwise. Mirrors the wiring in pages/EventDetail.jsx:
//   activeRound={selectActiveRound(rounds)}
//   noActiveRoundState={getNoActiveRoundState(rounds)}
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { selectActiveRound, getNoActiveRoundState } from "../src/utils/activeRound.js";

const FRONTEND_ROOT = fileURLToPath(new URL("..", import.meta.url));
const NOW = Date.parse("2026-12-15T15:54:30.000Z");

const makeRound = (status, order, overrides = {}) => ({
  _id: `round-${order}`,
  event: "evt",
  name: `Round ${order}`,
  order,
  status,
  // 2h 05m 30s after NOW.
  submissionDeadline: "2026-12-15T18:00:00.000Z",
  ...overrides,
});

let server;
let DualLiveTimer;
let realDateNow;

before(async () => {
  server = await createServer({
    root: FRONTEND_ROOT,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  ({ default: DualLiveTimer } = await server.ssrLoadModule("/src/components/live/DualLiveTimer.jsx"));
  realDateNow = Date.now;
  Date.now = () => NOW;
});

after(async () => {
  Date.now = realDateNow;
  await server?.close();
});

const renderProps = (props) =>
  renderToStaticMarkup(
    React.createElement(DualLiveTimer, {
      event: { _id: "evt", title: "Test Hackathon", eventEnd: "2026-12-20T00:00:00.000Z" },
      isOrganizer: false,
      socket: null,
      ...props,
    })
  );

// Render the timer the way EventDetail does for a given rounds list.
const renderEventRounds = (rounds) =>
  renderProps({ activeRound: selectActiveRound(rounds), noActiveRoundState: getNoActiveRoundState(rounds) });

const roundCard = (html) => {
  const start = html.indexOf("Active Round Countdown");
  assert.notEqual(start, -1, "Active Round Countdown card should render");
  return html.slice(start);
};

const digits = (html) => [...html.matchAll(/font-mono[^>]*>(\d{2})</g)].map((m) => m[1]);
const roundLabel = (card) => {
  const match = card.match(/rounded bg-secondary\/20">([^<]*)</);
  assert.ok(match, "round label should render");
  return match[1];
};

describe("EventDetail active round selection (issue #197)", () => {
  test("EventDetail no longer falls back to rounds[0]", () => {
    const source = readFileSync(new URL("../src/pages/EventDetail.jsx", import.meta.url), "utf8");
    assert.doesNotMatch(source, /rounds\[0\]/);
    assert.match(source, /activeRound=\{selectActiveRound\(rounds\)\}/);
  });

  test("counts down the active round when it is the only round", () => {
    const card = roundCard(renderEventRounds([makeRound("active", 1)]));
    assert.deepEqual(digits(card), ["02", "05", "30"]);
    assert.equal(roundLabel(card), "Round 1");
  });

  test("counts down the active round when earlier rounds are completed", () => {
    const card = roundCard(
      renderEventRounds([makeRound("completed", 1), makeRound("active", 2), makeRound("upcoming", 3)])
    );
    assert.deepEqual(digits(card), ["02", "05", "30"]);
    assert.equal(roundLabel(card), "Round 2");
  });

  test("counts down the first active round when multiple rounds are active", () => {
    const card = roundCard(renderEventRounds([makeRound("active", 1), makeRound("active", 2)]));
    assert.deepEqual(digits(card), ["02", "05", "30"]);
    assert.equal(roundLabel(card), "Round 1");
  });

  test("shows an upcoming state instead of the first round when all rounds are upcoming", () => {
    const card = roundCard(renderEventRounds([makeRound("upcoming", 1), makeRound("upcoming", 2)]));
    assert.match(card, /No active round yet/);
    assert.match(card, /upcoming/);
    assert.deepEqual(digits(card), [], "no countdown for a non-active round");
    assert.equal(roundLabel(card), "No timer");
    assert.doesNotMatch(card, /Round 1/);
  });

  test("shows an upcoming state when completed rounds are followed by an upcoming round", () => {
    const card = roundCard(renderEventRounds([makeRound("completed", 1), makeRound("upcoming", 2)]));
    assert.match(card, /No active round yet/);
    assert.deepEqual(digits(card), []);
  });

  test("shows a finished state when every round is completed", () => {
    const card = roundCard(renderEventRounds([makeRound("completed", 1), makeRound("completed", 2)]));
    assert.match(card, /No active round · all rounds finished/);
    assert.deepEqual(digits(card), []);
    assert.doesNotMatch(card, /Round 1/);
  });

  test("shows a finished state when rounds are completed or cancelled", () => {
    const card = roundCard(renderEventRounds([makeRound("cancelled", 1), makeRound("completed", 2)]));
    assert.match(card, /all rounds finished/);
    assert.deepEqual(digits(card), []);
  });

  test("shows the generic no-active-round state when the event has no rounds", () => {
    const card = roundCard(renderEventRounds([]));
    assert.match(card, /No active round/);
    assert.doesNotMatch(card, /upcoming|finished/);
    assert.deepEqual(digits(card), []);
  });

  test("ignores a non-active round even if a caller passes one directly", () => {
    for (const status of ["upcoming", "completed", "cancelled"]) {
      const card = roundCard(renderProps({ activeRound: makeRound(status, 1) }));
      assert.match(card, /No active round/, `${status} round must not be shown as active`);
      assert.deepEqual(digits(card), []);
      assert.doesNotMatch(card, /Round 1/);
    }
  });

  test("keeps the no-deadline message for an active round without a deadline", () => {
    const card = roundCard(renderEventRounds([makeRound("active", 1, { submissionDeadline: null })]));
    assert.match(card, /No submission deadline set/);
  });

  test("counts down an active round passed directly to DualLiveTimer", () => {
    const card = roundCard(renderProps({ activeRound: makeRound("active", 1) }));
    assert.deepEqual(digits(card), ["02", "05", "30"]);
    assert.equal(roundLabel(card), "Round 1");
  });
});
