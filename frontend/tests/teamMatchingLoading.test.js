import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { AxiosError } from "axios";
import api from "../src/services/api.js";
import { loadTeamMatchingData, loadTeamSeekersPage } from "../src/services/matchingService.js";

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

test("aborted slow response cannot replace the current result set (#318)", async () => {
  const controllerA = new AbortController();
  const staleResponses = [];
  api.defaults.adapter = async (config) => {
    if (config.url.includes("/event-a/")) {
      return new Promise((resolve) => {
        staleResponses.push(() => resolve(reply(config, config.url.endsWith("/my-request")
          ? { success: true, teamRequest: { _id: "stale" } }
          : { success: true, seekers: [{ _id: "stale" }] })));
      });
    }
    return reply(config, config.url.endsWith("/my-request")
      ? { success: true, teamRequest: { _id: "current" } }
      : { success: true, seekers: [{ _id: "current" }] });
  };

  const calls = [];
  const loadA = loadTeamMatchingData("event-a", {
    signal: controllerA.signal,
    onMyRequest: (r) => calls.push(["myRequest", r]),
    onMyRequestError: () => calls.push(["myRequestError"]),
    onSeekers: (s) => calls.push(["seekers", s]),
    onSeekersError: () => calls.push(["seekersError"]),
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  controllerA.abort();
  await loadTeamMatchingData("event-b", {
    signal: new AbortController().signal,
    onMyRequest: (r) => calls.push(["myRequest", r]),
    onMyRequestError: () => calls.push(["myRequestError"]),
    onSeekers: (s) => calls.push(["seekers", s]),
    onSeekersError: () => calls.push(["seekersError"]),
  });
  for (const resolveStale of staleResponses) resolveStale();
  await loadA;
  assert.deepEqual(calls, [
    ["myRequest", { _id: "current" }],
    ["seekers", [{ _id: "current" }]],
  ]);
});

test("requests the requested seeker page with active filters and returns pagination metadata", async () => {
  const pagination = { page: 2, limit: 10, total: 17, totalPages: 2, hasMore: false };
  const seekers = [{ _id: "s11" }];
  api.defaults.adapter = async (config) => {
    if (config.url.endsWith("/seekers")) {
      assert.deepEqual(config.params, {
        page: 2,
        limit: 10,
        skill: "React",
        experience: "advanced",
      });
      return reply(config, { success: true, seekers, pagination });
    }
    return reply(config, { success: true, teamRequest: null });
  };

  const data = await loadTeamSeekersPage("event-a", {
    page: 2,
    limit: 10,
    filters: { skill: "React", experience: "advanced" },
  });
  assert.deepEqual(data.seekers, seekers);
  assert.deepEqual(data.pagination, pagination);
});
