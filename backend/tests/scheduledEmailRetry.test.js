const { test } = require("node:test");
const assert = require("node:assert/strict");
const { retryDelay, permanentFailure } = require("../utils/scheduledEmailDispatcher");

test("retry delays double and are capped at one hour", () => {
  assert.deepEqual([1, 2, 3, 4].map(retryDelay), [60000, 120000, 240000, 480000]);
  assert.equal(retryDelay(100), 3600000);
});

test("SMTP permanent errors are not retried", () => {
  assert.equal(permanentFailure({ responseCode: 550 }), true);
  assert.equal(permanentFailure({ responseCode: 451 }), false);
  assert.equal(permanentFailure({ code: "ETIMEDOUT" }), false);
});
