import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mergeScheduledEmailPage,
  SCHEDULED_EMAIL_PAGE_SIZE,
} from "../src/utils/scheduledEmailHistory.js";

test("scheduled email pages append without duplicating records", () => {
  assert.equal(SCHEDULED_EMAIL_PAGE_SIZE, 10);
  const first = [{ _id: "mail-2" }, { _id: "mail-1" }];
  const second = [{ _id: "mail-1" }, { _id: "mail-0" }];
  const merged = mergeScheduledEmailPage(first, second);
  assert.deepEqual(
    merged.map((email) => email._id),
    ["mail-2", "mail-1", "mail-0"]
  );
});

test("an empty incoming page leaves the current history unchanged", () => {
  const current = [{ _id: "mail-1" }];
  assert.deepEqual(mergeScheduledEmailPage(current, []), current);
  assert.deepEqual(mergeScheduledEmailPage([], undefined), []);
});
