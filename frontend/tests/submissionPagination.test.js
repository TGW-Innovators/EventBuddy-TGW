import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SUBMISSIONS_PAGE_SIZE,
  mergePaginatedSubmissions,
  extractSubmissionsPagination,
} from "../src/utils/submissionPagination.js";

describe("Participant submission history load-more helpers", () => {
  it("extracts initial pagination metadata and defaults", () => {
    assert.equal(SUBMISSIONS_PAGE_SIZE, 10);

    const first = extractSubmissionsPagination(
      {
        submissions: [{ _id: "sub-3" }, { _id: "sub-2" }],
        totalCount: 3,
        currentPage: 1,
        hasMore: true,
      },
      1
    );
    assert.equal(first.items.length, 2);
    assert.equal(first.totalCount, 3);
    assert.equal(first.currentPage, 1);
    assert.equal(first.hasMore, true);
  });

  it("appends subsequent pages and deduplicates overlapping submission IDs", () => {
    const page1 = [{ _id: "sub-3" }, { _id: "sub-2" }];
    const page2 = [{ _id: "sub-2" }, { _id: "sub-1" }];

    const merged = mergePaginatedSubmissions(page1, page2);
    assert.deepEqual(
      merged.map((item) => item._id),
      ["sub-3", "sub-2", "sub-1"]
    );

    const last = extractSubmissionsPagination(
      {
        submissions: [{ _id: "sub-1" }],
        totalCount: 3,
        currentPage: 2,
        hasMore: false,
      },
      2,
      merged.length
    );
    assert.equal(last.currentPage, 2);
    assert.equal(last.totalCount, 3);
    assert.equal(last.hasMore, false);
  });
});
