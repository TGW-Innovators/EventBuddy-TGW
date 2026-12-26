import { test } from "node:test";
import assert from "node:assert/strict";
import { monitoringComplete, loadMonitoringPage, mergeSubmissionPage, SUBMISSION_PAGE_SIZE } from "../src/utils/submissionPages.js";
const page = (n, total = 57) => ({ success: true, currentPage: n, totalPages: Math.ceil(total / 20), totalCount: total, submissions: Array.from({ length: Math.max(0, Math.min(20, total - (n - 1) * 20)) }, (_, i) => ({ _id: String((n - 1) * 20 + i) })) });
test("bounded pages accumulate all 57 records", () => {
  assert.equal(SUBMISSION_PAGE_SIZE, 20);
  let rows = [];
  for (let n = 1; n <= 3; n++) rows = mergeSubmissionPage(rows, page(n));
  assert.equal(rows.length, 57);
  assert.equal(rows[56]._id, "56");
  assert.equal(mergeSubmissionPage(rows, page(3)).length, 57);
});
test("first page resets old event records and handles empty events", () => {
  assert.deepEqual(mergeSubmissionPage(page(1).submissions, page(1, 0)), []);
});
test("invalid responses are rejected", () => {
  assert.throws(() => mergeSubmissionPage([], { success: false }));
});

test("registration rejection or unsuccessful response preserves successful submissions", async () => {
  for (const reject of [true, false]) {
    const api = { get: async (url, options) => {
      if (url.startsWith("/registrations")) {
        if (reject) throw new Error("offline");
        return { data: { success: false } };
      }
      assert.deepEqual(options.params, { page: 1, limit: 20 });
      return { data: page(1) };
    }};
    const result = await loadMonitoringPage(api, "event");
    assert.equal(result.registrationFailed, true);
    assert.equal(result.submissionFailed, false);
    assert.equal(result.rows.length, 20);
    assert.equal(result.pagination.totalCount, 57);
  }
});
test("submission failure preserves successful registrations", async () => {
  const teams = [{ _id: "team" }];
  const api = { get: async url => {
    if (url.startsWith("/registrations")) return { data: { success: true, currentPage: 1, totalPages: 1, totalCount: 1, registrations: teams } };
    throw new Error("offline");
  }};
  const result = await loadMonitoringPage(api, "event");
  assert.deepEqual(result.teams, teams);
  assert.equal(result.submissionFailed, true);
  assert.equal(result.rows, undefined);
});
test("later pages do not refetch registrations", async () => {
  const api = { get: async (url, options) => {
    assert.equal(url, "/submissions/event/event");
    assert.deepEqual(options.params, { page: 2, limit: 20 });
    return { data: page(2) };
  }};
  const result = await loadMonitoringPage(api, "event", { registrationPage: null, submissionPage: 2, submissions: page(1).submissions });
  assert.equal(result.rows.length, 40);
  assert.equal(result.teams, undefined);
});

test("monitoring loads 43 registrations and 21 submissions independently", async () => {
  const calls = [];
  const api = { get: async (url, { params }) => {
    const field = url.split("/")[1];
    calls.push([field, params.page, params.limit]);
    const { submissions, ...metadata } = page(params.page, field === "registrations" ? 43 : 21);
    return { data: { ...metadata, [field]: submissions } };
  }};
  const first = await loadMonitoringPage(api, "event");
  assert.equal(first.registrationPagination.totalCount, 43);
  assert.equal(first.teams.length, 20);
  const lastSub = await loadMonitoringPage(api, "event", {
    registrationPage: null, submissionPage: 2, submissions: first.rows,
  });
  assert.equal(lastSub.rows.length, 21);
  assert.equal(monitoringComplete(first.registrationPagination, lastSub.pagination), false);
  const second = await loadMonitoringPage(api, "event", {
    registrationPage: 2, submissionPage: null, teams: first.teams,
  });
  const last = await loadMonitoringPage(api, "event", {
    registrationPage: 3, submissionPage: null, teams: second.teams,
  });
  assert.equal(last.teams.length, 43);
  assert.equal(monitoringComplete(last.registrationPagination, first.pagination), false);
  assert.equal(monitoringComplete(last.registrationPagination, lastSub.pagination), true);
  assert.deepEqual(calls, [
    ["registrations", 1, 20], ["submissions", 1, 20], ["submissions", 2, 20],
    ["registrations", 2, 20], ["registrations", 3, 20],
  ]);
});

test("a failed registration continuation can be retried without duplicating teams", async () => {
  const teams = page(1).submissions;
  const options = { registrationPage: 2, submissionPage: null, teams };
  const api = { get: async () => { throw new Error("offline"); } };
  const failure = await loadMonitoringPage(api, "event", options);
  assert.equal(failure.registrationFailed, true);
  assert.equal(failure.registrationPagination, undefined);
  assert.equal(failure.teams, undefined);
  api.get = async () => ({ data: {
    success: true, registrations: [{ _id: "19" }, { _id: "20" }],
    currentPage: 2, totalPages: 2, totalCount: 21,
  } });
  const retry = await loadMonitoringPage(api, "event", options);
  assert.equal(retry.teams.length, 21);
  assert.equal(retry.submissionFailed, false);
});

test("zero totals count as complete only after both requests succeed", async () => {
  const initial = { currentPage: 0, totalPages: 0, totalCount: 0 };
  const api = { get: async url => ({ data: {
    success: true, currentPage: 1, totalPages: 0, totalCount: 0,
    [url.split("/")[1]]: [],
  } }) };
  const empty = await loadMonitoringPage(api, "event");
  assert.equal(monitoringComplete(initial, empty.pagination), false);
  assert.equal(monitoringComplete(empty.registrationPagination, initial), false);
  assert.equal(monitoringComplete(empty.registrationPagination, empty.pagination), true);
  assert.deepEqual(empty.teams, []);
  assert.deepEqual(empty.rows, []);
});
