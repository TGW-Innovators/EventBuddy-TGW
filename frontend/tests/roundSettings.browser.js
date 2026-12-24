import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import RoundManager from "../src/components/features/RoundManager.jsx";
import api from "../src/services/api.js";

const results = [];
const originalAdapter = api.defaults.adapter;

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(label + ": expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
  }
}

async function waitFor(check, label, timeout = 3000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error("Timed out waiting for " + label);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** In-memory stand-in for the rounds API. Records every write request. */
function serveRounds(initialRounds = []) {
  const server = { rounds: initialRounds, writes: [], failWrites: false };
  api.defaults.adapter = async (config) => {
    const respond = (data) => ({ config, status: 200, data: { success: true, ...data }, headers: {} });
    if (config.method === "get") return respond({ rounds: server.rounds });

    const body = JSON.parse(config.data);
    server.writes.push({ method: config.method, url: config.url, body });
    if (config.method === "post") {
      const round = { ...body, _id: "round-new" };
      server.rounds = [...server.rounds, round];
      return respond({ round });
    }
    if (config.method === "put") {
      if (server.failWrites) throw new Error("rounds API unavailable");
      const saved = server.rounds.find(({ _id }) => config.url === "/rounds/" + _id);
      const round = { ...saved, ...body };
      server.rounds = server.rounds.map((entry) => (entry === saved ? round : entry));
      return respond({ round });
    }
    throw new Error("Unexpected request: " + config.method + " " + config.url);
  };
  return server;
}

async function scenario(name, run) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  globalThis.roundSettingsTestToasts = [];
  try {
    await run({ host, root });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.stack || error) });
  } finally {
    flushSync(() => root.unmount());
    api.defaults.adapter = originalAdapter;
    host.remove();
    delete globalThis.roundSettingsTestToasts;
  }
}

async function mountManager({ host, root }, props = { isOrganizer: true }) {
  flushSync(() => root.render(React.createElement(RoundManager, { eventId: "event-1", ...props })));
  await waitFor(() => !host.querySelector(".animate-spin"), "rounds to load");
}

function button(host, text) {
  const match = [...host.querySelectorAll("button")].find((el) => el.textContent.trim() === text);
  if (!match) throw new Error("Missing button: " + text);
  return match;
}

function checkbox(host, label) {
  const match = [...host.querySelectorAll("label")].find((el) => el.textContent.trim() === label);
  if (!match?.control) throw new Error("Missing labelled control: " + label);
  return match.control;
}

const settingsIn = (host) => ({
  isPublic: checkbox(host, "Visible to participants").checked,
  schedulePaused: checkbox(host, "Pause automatic schedule").checked,
});

const settingsSent = ({ body }) => ({ isPublic: body.isPublic, schedulePaused: body.schedulePaused });

const SETTING_BADGES = ["Public", "Private", "Schedule: automatic", "Schedule: paused"];

const badgesOn = (element) =>
  [...element.querySelectorAll("span")].map((el) => el.textContent).filter((text) => SETTING_BADGES.includes(text));

function typeInto(host, name, value) {
  const input = host.querySelector(`[name="${name}"]`);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, value);
  input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

const makeRound = (overrides = {}) => ({
  _id: "round-1", name: "Qualifier", description: "", roundType: "online", order: 1,
  status: "upcoming", isPublic: true, schedulePaused: false, ...overrides,
});

function card(host, name) {
  const heading = [...host.querySelectorAll("h4")].find((el) => el.textContent === name);
  if (!heading) throw new Error("Missing round card: " + name);
  return heading.closest(".glass-card");
}

async function edit(host, name) {
  card(host, name).querySelector('[title="Edit round"]').click();
  await waitFor(() => host.querySelector('[name="name"]')?.value === name, "the form for " + name);
}

async function save(host) {
  button(host, "Save Round").click();
  await waitFor(() => !host.querySelector('[name="name"]'), "the form to close after saving");
}

async function runAll() {
  await scenario("creating a round starts public and automatic and sends the chosen settings", async ({ host, root }) => {
    const server = serveRounds();
    await mountManager({ host, root });
    button(host, "Add Round").click();
    await waitFor(() => host.querySelector('[name="name"]'), "the form");
    equal(settingsIn(host), { isPublic: true, schedulePaused: false }, "default settings");

    for (const label of ["Visible to participants", "Pause automatic schedule"]) {
      const help = document.getElementById(checkbox(host, label).getAttribute("aria-describedby"));
      equal(Boolean(help?.textContent), true, "accessible help for " + label);
    }

    typeInto(host, "name", "Finals");
    checkbox(host, "Visible to participants").click();
    checkbox(host, "Pause automatic schedule").click();
    await save(host);
    equal(server.writes.map(({ method, url }) => [method, url]), [["post", "/rounds/event/event-1"]], "request");
    equal(settingsSent(server.writes[0]), { isPublic: false, schedulePaused: true }, "created settings");
    equal(badgesOn(card(host, "Finals")), ["Private", "Schedule: paused"], "created round badges");
  });

  await scenario("editing hydrates saved settings and unrelated edits preserve them", async ({ host, root }) => {
    const server = serveRounds([makeRound({ isPublic: false, schedulePaused: true })]);
    await mountManager({ host, root });
    await edit(host, "Qualifier");
    equal(settingsIn(host), { isPublic: false, schedulePaused: true }, "hydrated settings");
    typeInto(host, "description", "Updated brief");
    await save(host);
    equal(server.writes.map(({ method, url }) => [method, url]), [["put", "/rounds/round-1"]], "request");
    equal(settingsSent(server.writes[0]), { isPublic: false, schedulePaused: true }, "preserved settings");
  });

  await scenario("legacy rounds without settings are edited as public and automatic", async ({ host, root }) => {
    const server = serveRounds([makeRound({ isPublic: null, schedulePaused: undefined })]);
    await mountManager({ host, root });
    await edit(host, "Qualifier");
    equal(settingsIn(host), { isPublic: true, schedulePaused: false }, "legacy settings");
    await save(host);
    equal(settingsSent(server.writes[0]), { isPublic: true, schedulePaused: false }, "saved legacy settings");
  });

  await scenario("visibility and schedule can be switched on and off again", async ({ host, root }) => {
    const server = serveRounds([makeRound()]);
    await mountManager({ host, root });
    equal(badgesOn(card(host, "Qualifier")), ["Public", "Schedule: automatic"], "initial badges");
    for (const [expected, badges] of [
      [{ isPublic: false, schedulePaused: true }, ["Private", "Schedule: paused"]],
      [{ isPublic: true, schedulePaused: false }, ["Public", "Schedule: automatic"]],
    ]) {
      await edit(host, "Qualifier");
      checkbox(host, "Visible to participants").click();
      checkbox(host, "Pause automatic schedule").click();
      await save(host);
      equal(settingsSent(server.writes.at(-1)), expected, "switched settings");
      equal(badgesOn(card(host, "Qualifier")), badges, "switched badges");
    }
  });

  await scenario("a failed save keeps the form open with the chosen settings", async ({ host, root }) => {
    const server = serveRounds([makeRound()]);
    server.failWrites = true;
    await mountManager({ host, root });
    await edit(host, "Qualifier");
    checkbox(host, "Visible to participants").click();
    button(host, "Save Round").click();
    await waitFor(
      () => globalThis.roundSettingsTestToasts.some(([message]) => message === "Failed to save round."),
      "the error toast"
    );
    equal(settingsIn(host), { isPublic: false, schedulePaused: false }, "chosen settings");
    equal(badgesOn(card(host, "Qualifier")), ["Public", "Schedule: automatic"], "unsaved badges");
  });

  await scenario("non-organizers see the round without settings or management controls", async ({ host, root }) => {
    serveRounds([makeRound()]);
    await mountManager({ host, root }, {});
    equal(Boolean(card(host, "Qualifier")), true, "round card");
    equal(badgesOn(host), [], "settings badges");
    equal(host.querySelectorAll("button, input").length, 0, "management controls");
  });

  await scenario("switching to another round while editing loads that round", async ({ host, root }) => {
    const server = serveRounds([
      makeRound(),
      makeRound({ _id: "round-2", name: "Finals", order: 2, isPublic: false, schedulePaused: true }),
    ]);
    await mountManager({ host, root });
    await edit(host, "Qualifier");
    await edit(host, "Finals");
    equal(settingsIn(host), { isPublic: false, schedulePaused: true }, "second round settings");
    await save(host);
    equal([server.writes[0].url, server.writes[0].body.name], ["/rounds/round-2", "Finals"], "saved round");
  });

  await scenario("pausing keeps a status the scheduler changed after the page loaded", async ({ host, root }) => {
    const server = serveRounds([makeRound()]);
    await mountManager({ host, root });
    server.rounds = [makeRound({ status: "active" })];
    await edit(host, "Qualifier");
    checkbox(host, "Pause automatic schedule").click();
    await save(host);
    equal("status" in server.writes[0].body, false, "unchanged status in request");
    equal(card(host, "Qualifier").textContent.includes("active"), true, "current status on card");

    await edit(host, "Qualifier");
    typeInto(host, "status", "completed");
    await save(host);
    equal(server.writes[1].body.status, "completed", "changed status in request");
  });

  report(results);
}

function report(outcome) {
  const element = document.createElement("pre");
  element.id = "round-settings-test-results";
  element.textContent = encodeURIComponent(JSON.stringify(outcome));
  document.body.appendChild(element);
}

runAll().catch((error) => report([{ name: "runner", passed: false, error: String(error.stack || error) }]));
