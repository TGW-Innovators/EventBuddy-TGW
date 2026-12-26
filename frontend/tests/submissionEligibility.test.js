import test from "node:test";
import assert from "node:assert/strict";
import { getSubmissionClosedReason } from "../src/utils/submissionEligibility.js";

const now = new Date("2026-06-15T12:00:00.000Z");
const notAccepting = "This event is not accepting submissions.";

test("published and ongoing events accept submissions until the deadline passes", () => {
  for (const status of ["published", "ongoing"]) {
    assert.equal(getSubmissionClosedReason({ status }, now), null);
    assert.equal(
      getSubmissionClosedReason({ status, submissionDeadline: now.toISOString() }, now),
      null
    );
    assert.equal(
      getSubmissionClosedReason({ status, submissionDeadline: "2026-06-15T11:59:59.999Z" }, now),
      "The submission deadline has passed."
    );
  }
});

test("other event statuses do not accept submissions", () => {
  for (const status of ["draft", "completed", "cancelled", undefined]) {
    assert.equal(getSubmissionClosedReason({ status }, now), notAccepting);
  }
});

test("a missing event does not accept submissions", () => {
  assert.equal(getSubmissionClosedReason(null, now), "This event no longer exists.");
});
