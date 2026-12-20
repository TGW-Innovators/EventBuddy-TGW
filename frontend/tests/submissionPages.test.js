import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMonitoringPage, mergeSubmissionPage, SUBMISSION_PAGE_SIZE } from "../src/utils/submissionPages.js";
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
    const result = await loadMonitoringPage(api, "event", 1, []);
    assert.equal(result.registrationFailed, true);
    assert.equal(result.submissionFailed, false);
    assert.equal(result.rows.length, 20);
    assert.equal(result.pagination.totalCount, 57);
  }
});
test("submission failure preserves successful registrations", async () => {
  const teams = [{ _id: "team" }];
  const api = { get: async url => {
    if (url.startsWith("/registrations")) return { data: { success: true, registrations: teams } };
    throw new Error("offline");
  }};
  const result = await loadMonitoringPage(api, "event", 1, []);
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
  const result = await loadMonitoringPage(api, "event", 2, page(1).submissions);
  assert.equal(result.rows.length, 40);
  assert.equal(result.teams, undefined);
});
