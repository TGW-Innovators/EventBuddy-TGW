import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { AxiosError } from "axios";
import api from "../src/services/api.js";
import { loadTeamMatchingData } from "../src/services/matchingService.js";

const originalAdapter = api.defaults.adapter;
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      removeItem: () => {},
    },
  });
});

afterEach(() => {
  api.defaults.adapter = originalAdapter;
  if (storageDescriptor) Object.defineProperty(globalThis, "localStorage", storageDescriptor);
  else delete globalThis.localStorage;
});

const reply = (config, data) => ({ config, status: 200, data, headers: {} });
const fail = (config, status, message = "Request failed") => {
  throw new AxiosError(message, "ERR_BAD_RESPONSE", config, undefined, {
    config, status, data: { message }, headers: {},
  });
};

test("explicitly passes null when API returns teamRequest: null (#318)", async () => {
  const seekers = [{ _id: "s1" }];
  api.defaults.adapter = async (config) => {
    if (config.url === "/matching/event/event-b/my-request") {
      return reply(config, { success: true, teamRequest: null });
    }
    return reply(config, { success: true, seekers });
  };

  const calls = [];
  await loadTeamMatchingData("event-b", {
    signal: new AbortController().signal,
    onMyRequest: (r) => calls.push(["myRequest", r]),
    onMyRequestError: () => calls.push(["myRequestError"]),
    onSeekers: (s) => calls.push(["seekers", s]),
    onSeekersError: () => calls.push(["seekersError"]),
  });

  assert.deepEqual(calls, [["myRequest", null], ["seekers", seekers]]);
});

test("surfaces my-request failure without discarding successful seekers (#318)", async () => {
  const seekers = [{ _id: "s1" }];
  api.defaults.adapter = async (config) => {
    assert.equal(config.handleErrorLocally, true);
    if (config.url.endsWith("/my-request")) return fail(config, 500, "Profile unavailable");
    return reply(config, { success: true, seekers });
  };

  const calls = [];
  await loadTeamMatchingData("event-a", {
    signal: new AbortController().signal,
    onMyRequest: (r) => calls.push(["myRequest", r]),
    onMyRequestError: (err) => calls.push(["myRequestError", err.response?.data?.message]),
    onSeekers: (s) => calls.push(["seekers", s]),
    onSeekersError: () => calls.push(["seekersError"]),
  });

  assert.deepEqual(calls, [["myRequestError", "Profile unavailable"], ["seekers", seekers]]);
});

test("surfaces seekers failure without discarding valid teamRequest (#318)", async () => {
  const teamRequest = { _id: "r1", skills: ["React"] };
  api.defaults.adapter = async (config) => {
    if (config.url.endsWith("/my-request")) return reply(config, { success: true, teamRequest });
    return fail(config, 503, "Seekers unavailable");
  };

  const calls = [];
  await loadTeamMatchingData("event-a", {
    signal: new AbortController().signal,
    onMyRequest: (r) => calls.push(["myRequest", r]),
    onMyRequestError: () => calls.push(["myRequestError"]),
    onSeekers: (s) => calls.push(["seekers", s]),
    onSeekersError: (err) => calls.push(["seekersError", err.response?.data?.message]),
  });

  assert.deepEqual(calls, [["myRequest", teamRequest], ["seekersError", "Seekers unavailable"]]);
});

test("treats malformed success payloads as errors (#318)", async () => {
  api.defaults.adapter = async (config) => {
    if (config.url.endsWith("/my-request")) return reply(config, { success: false });
    return reply(config, { success: true, seekers: null });
  };

  const calls = [];
  await loadTeamMatchingData("event-a", {
    signal: new AbortController().signal,
    onMyRequest: () => calls.push(["myRequest"]),
    onMyRequestError: () => calls.push(["myRequestError"]),
    onSeekers: () => calls.push(["seekers"]),
    onSeekersError: () => calls.push(["seekersError"]),
  });

  assert.deepEqual(calls, [["myRequestError"], ["seekersError"]]);
});

test("aborted slow response from previous event never invokes callbacks (#318)", async () => {
  const controllerA = new AbortController();
  let resolveA;
  api.defaults.adapter = async (config) => {
    if (config.url.includes("/event-a/")) {
      return new Promise((resolve) => {
        resolveA = () => resolve(reply(config, { success: true, teamRequest: { _id: "stale" }, seekers: [{ _id: "stale" }] }));
      });
    }
    return reply(config, { success: true, teamRequest: null, seekers: [] });
  };

  const callsA = [];
  const loadA = loadTeamMatchingData("event-a", {
    signal: controllerA.signal,
    onMyRequest: (r) => callsA.push(["myRequest", r]),
    onMyRequestError: () => callsA.push(["myRequestError"]),
    onSeekers: (s) => callsA.push(["seekers", s]),
    onSeekersError: () => callsA.push(["seekersError"]),
  });

  controllerA.abort();
  if (resolveA) resolveA();
  await loadA;
  assert.deepEqual(callsA, []);
});
