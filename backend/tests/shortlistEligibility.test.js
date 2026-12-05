const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const {
  isEligibleForAiShortlist,
} = require("../utils/shortlistEligibility");

const createSubmission = (overrides = {}) => ({
  screeningStatus: "completed",
  aiProcessedAt: new Date(),
  aiScore: 85,
  ...overrides,
});

describe("AI shortlist eligibility", () => {
  test("accepts successfully screened submissions", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission()), true);
  });

  test("rejects queued submissions", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ screeningStatus: "queued" })), false);
  });

  test("rejects processing submissions", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ screeningStatus: "processing" })), false);
  });

  test("rejects failed submissions", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ screeningStatus: "failed" })), false);
  });

  test("rejects missing processing timestamps", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ aiProcessedAt: null })), false);
  });

  test("rejects invalid processing timestamps", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ aiProcessedAt: new Date("invalid") })), false);
  });

  test("rejects missing scores", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ aiScore: null })), false);
  });

  test("rejects non-numeric scores", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ aiScore: "85" })), false);
  });

  test("rejects scores above 100", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ aiScore: 101 })), false);
  });

  test("rejects negative scores", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ aiScore: -1 })), false);
  });

  test("accepts a valid zero score", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ aiScore: 0 })), true);
  });

  test("allows organizer-facing statuses after completed screening", () => {
    assert.equal(isEligibleForAiShortlist(createSubmission({ status: "shortlisted" })), true);
  });

  test("rejects null submissions", () => {
    assert.equal(isEligibleForAiShortlist(null), false);
  });
});
