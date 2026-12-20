import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { AxiosError } from "axios";
import api from "../src/services/api.js";
import { loadEventDetails } from "../src/services/eventService.js";

const event = { _id: "event-1", title: "Public hackathon" };
const tracks = [{ _id: "track-1", name: "AI" }];
const originalAdapter = api.defaults.adapter;
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let removedTokens;

beforeEach(() => {
  removedTokens = [];
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      removeItem: key => removedTokens.push(key),
    },
  });
});

afterEach(() => {
  api.defaults.adapter = originalAdapter;
  if (storageDescriptor) Object.defineProperty(globalThis, "localStorage", storageDescriptor);
  else delete globalThis.localStorage;
});

const reply = (config, data) => ({ config, status: 200, data, headers: {} });
const fail = (config, status) => {
  throw new AxiosError("Request failed", "ERR_BAD_RESPONSE", config, undefined, {
    config, status, data: { message: "Request failed" }, headers: {},
  });
};

function observeLoad(id = event._id, controller = new AbortController()) {
  const changes = [];
  const done = loadEventDetails(id, {
    signal: controller.signal,
    onEvent: value => changes.push(["event", value]),
    onEventError: () => changes.push(["eventError"]),
    onTracks: value => changes.push(["tracks", value]),
    onTracksError: () => changes.push(["tracksError"]),
  });
  return { done, changes, controller };
}

for (const status of [500, 401, 403, 429]) {
  test(`successful event survives a tracks HTTP ${status} failure`, async () => {
    const requests = [];
    api.defaults.adapter = async config => {
      requests.push(config.url);
      if (config.url === "/events/event-1") return reply(config, { success: true, event });
      assert.equal(config.handleErrorLocally, true);
      return fail(config, status);
    };
    const { done, changes } = observeLoad();
    await done;
    assert.deepEqual(changes, [["event", event], ["tracksError"]]);
    assert.deepEqual(requests, ["/events/event-1", "/tracks/event/event-1"]);
    assert.deepEqual(removedTokens, [], "optional request cannot clear the session");
  });
}

test("event becomes available while tracks are still pending", async () => {
  let resolveTracks, notifyPending;
  const pending = new Promise(resolve => { notifyPending = resolve; });
  api.defaults.adapter = async config => {
    if (config.url.startsWith("/events/")) return reply(config, { success: true, event });
    return new Promise(resolve => {
      resolveTracks = () => resolve(reply(config, { success: true, tracks }));
      notifyPending();
    });
  };
  const { done, changes } = observeLoad();
  await pending;
  assert.deepEqual(changes, [["event", event]]);
  resolveTracks();
  await done;
  assert.deepEqual(changes, [["event", event], ["tracks", tracks]]);
});

test("valid empty tracks are distinct from a failed or malformed response", async () => {
  for (const [body, expected] of [
    [{ success: true, tracks: [] }, ["tracks", []]],
    [{ success: false }, ["tracksError"]],
    [{ success: true, tracks: null }, ["tracksError"]],
  ]) {
    api.defaults.adapter = async config => reply(config, config.url.startsWith("/events/")
      ? { success: true, event }
      : body);
    const { done, changes } = observeLoad();
    await done;
    assert.deepEqual(changes, [["event", event], expected]);
  }
});

test("event failure invokes only the event error path and never requests tracks", async () => {
  for (const body of [null, { success: false }, { success: true }]) {
    const requests = [];
    api.defaults.adapter = async config => {
      requests.push(config.url);
      return body === null ? fail(config, 404) : reply(config, body);
    };
    const { done, changes } = observeLoad();
    await done;
    assert.deepEqual(changes, [["eventError"]]);
    assert.deepEqual(requests, ["/events/event-1"]);
  }
});

test("an aborted request cannot report tracks or errors for a previous event", async () => {
  let finish, notifyPending;
  const pending = new Promise(resolve => { notifyPending = resolve; });
  api.defaults.adapter = async config => {
    if (config.url.startsWith("/events/")) return reply(config, { success: true, event });
    return new Promise(resolve => {
      finish = () => resolve(reply(config, { success: true, tracks }));
      notifyPending();
    });
  };
  const { done, changes, controller } = observeLoad();
  await pending;
  controller.abort();
  finish();
  await done;
  assert.deepEqual(changes, [["event", event]]);
});
