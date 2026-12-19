import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeSubmissionPage, SUBMISSION_PAGE_SIZE } from "../src/utils/submissionPages.js";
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
