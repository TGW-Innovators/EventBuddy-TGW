import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_POLL_PAGE_SIZE,
  mergeInitialPolls,
  prependLivePoll,
  appendOlderPolls,
} from "./pollPagination.js";

test("mergeInitialPolls keeps in-flight live polls ahead and deduplicates by _id", () => {
  const live = { _id: "p3", question: "Live" };
  const fetched = [
    { _id: "p3", question: "Fetched dup" },
    { _id: "p2", question: "Two" },
    { _id: "p1", question: "One" },
  ];
  assert.equal(DEFAULT_POLL_PAGE_SIZE, 20);
  const merged = mergeInitialPolls([live], fetched);
  assert.deepEqual(
    merged.map((p) => p._id),
    ["p3", "p2", "p1"]
  );
  assert.equal(merged[0].question, "Live");
});

test("prependLivePoll inserts new polls first and updates duplicates in place", () => {
  const initial = [{ _id: "p2", question: "Two" }, { _id: "p1", question: "One" }];
  const withNew = prependLivePoll(initial, { _id: "p3", question: "Three" });
  assert.deepEqual(
    withNew.map((p) => p._id),
    ["p3", "p2", "p1"]
  );
  const updated = prependLivePoll(withNew, { _id: "p2", question: "Two updated" });
  assert.deepEqual(
    updated.map((p) => p._id),
    ["p3", "p2", "p1"]
  );
  assert.equal(updated[1].question, "Two updated");
});

test("appendOlderPolls appends older pages without duplicating boundary polls", () => {
  const existing = [{ _id: "p4" }, { _id: "p3" }];
  const older = [{ _id: "p3" }, { _id: "p2" }, { _id: "p1" }];
  const combined = appendOlderPolls(existing, older);
  assert.deepEqual(
    combined.map((p) => p._id),
    ["p4", "p3", "p2", "p1"]
  );
});
