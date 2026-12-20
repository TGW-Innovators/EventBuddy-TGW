// Component-level regression tests for the Active Round Countdown in
// DualLiveTimer (issue #159). The real component is loaded through Vite's SSR
// module loader (Vite is already a dev dependency, so no extra test libraries
// are needed) and rendered with react-dom/server.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const FRONTEND_ROOT = fileURLToPath(new URL("..", import.meta.url));
const NOW = Date.parse("2026-12-15T15:54:30.000Z");

// Shaped like a Round document returned by GET /api/rounds/event/:eventId.
const makeRound = (overrides = {}) => ({
  _id: "665f1c2e8b3a4d0012345678",
  event: "665f1c2e8b3a4d0012340000",
  name: "Prototype Round",
  description: "",
  roundType: "online",
  order: 1,
  status: "active",
  startDate: "2026-12-14T09:00:00.000Z",
  endDate: "2026-12-16T18:00:00.000Z",
  // 2h 05m 30s after NOW.
  submissionDeadline: "2026-12-15T18:00:00.000Z",
  isPublic: true,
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

const render = (activeRound) =>
  renderToStaticMarkup(
    React.createElement(DualLiveTimer, {
      event: { _id: "evt", title: "Test Hackathon", eventEnd: "2026-12-20T00:00:00.000Z" },
      activeRound,
      isOrganizer: false,
      socket: null,
    })
  );

// Only the Active Round Countdown card, so the event clock cannot satisfy
// the assertions by accident.
const roundCard = (html) => {
  const start = html.indexOf("Active Round Countdown");
  assert.notEqual(start, -1, "Active Round Countdown card should render");
  return html.slice(start);
};

const digits = (html) => [...html.matchAll(/font-mono[^>]*>(\d{2})</g)].map((m) => m[1]);

describe("DualLiveTimer active round countdown", () => {
  test("counts down to the round's submissionDeadline", () => {
    const card = roundCard(render(makeRound()));

    assert.deepEqual(digits(card), ["02", "05", "30"]);
    assert.match(card, /Prototype Round/);
    assert.doesNotMatch(card, /No submission deadline set/);
  });

  test("shows the no-deadline state when the round has no submissionDeadline", () => {
    const card = roundCard(render(makeRound({ submissionDeadline: null })));

    assert.match(card, /No submission deadline set/);
    assert.deepEqual(digits(card), [], "no zero countdown should be shown");
  });

  test("does not read the non-existent legacy `deadline` field", () => {
    const round = makeRound({ deadline: "2026-12-15T18:00:00.000Z" });
    delete round.submissionDeadline;
    const card = roundCard(render(round));

    assert.match(card, /No submission deadline set/);
    assert.deepEqual(digits(card), []);
  });

  test("treats an invalid submissionDeadline as no deadline", () => {
    const card = roundCard(render(makeRound({ submissionDeadline: "not-a-date" })));

    assert.match(card, /No submission deadline set/);
  });

  test("shows 00:00:00 once the submissionDeadline has passed", () => {
    const card = roundCard(render(makeRound({ submissionDeadline: "2026-12-15T15:00:00.000Z" })));

    assert.deepEqual(digits(card), ["00", "00", "00"]);
  });

  test("shows the no-active-round state when there is no round", () => {
    const card = roundCard(render(null));

    assert.match(card, /No active round/);
    assert.deepEqual(digits(card), []);
  });
});
