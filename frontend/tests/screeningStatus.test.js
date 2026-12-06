import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  getScreeningState,
  getScreeningCounts,
  isScreeningActive,
  isScreeningComplete,
} from "../src/utils/screeningStatus.js";

describe("AI screening lifecycle", () => {
  test("keeps polling while a submission transitions from queued to processing", () => {
    const submission = { status: "screening_pending", screeningStatus: "queued" };

    assert.equal(getScreeningState(submission), "queued");
    assert.equal(isScreeningActive(submission), true);

    submission.status = "screening";
    submission.screeningStatus = "processing";

    assert.equal(getScreeningState(submission), "processing");
    assert.equal(isScreeningActive(submission), true);
    assert.equal(isScreeningComplete(submission), false);
  });

  test("stops polling only after screening reaches a terminal state", () => {
    const submission = { status: "screening", screeningStatus: "processing" };
    assert.equal(isScreeningActive(submission), true);

    submission.status = "screened";
    submission.screeningStatus = "completed";

    assert.equal(isScreeningActive(submission), false);
    assert.equal(isScreeningComplete(submission), true);
  });

  test("counts only completed screenings and keeps failures separate", () => {
    const submissions = [
      { status: "screening_pending", screeningStatus: "queued" },
      { status: "screening", screeningStatus: "processing" },
      { status: "screened", screeningStatus: "completed", aiScore: 91 },
      { status: "submitted", screeningStatus: "failed", aiScore: null },
      { status: "submitted", screeningStatus: "not_started" },
    ];

    assert.deepEqual(getScreeningCounts(submissions), {
      queued: 1,
      processing: 1,
      completed: 1,
      failed: 1,
      active: 2,
    });
    assert.equal(submissions.filter(isScreeningComplete).length, 1);
  });

  test("prefers the dedicated lifecycle state over the broader submission status", () => {
    const submission = {
      status: "screening",
      screeningStatus: "completed",
    };

    assert.equal(getScreeningState(submission), "completed");
    assert.equal(isScreeningActive(submission), false);
  });

  test("supports legacy records without screeningStatus", () => {
    assert.equal(getScreeningState({ status: "screening_pending" }), "queued");
    assert.equal(getScreeningState({ status: "screening" }), "processing");
    assert.equal(getScreeningState({ status: "screened" }), "completed");
    assert.equal(getScreeningState({ status: "submitted" }), "not_started");
  });
});
