const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_PORT,
  MIN_PORT,
  MAX_PORT,
  validatePort,
} = require("../utils/envConfig");

describe("PORT environment variable validation", () => {
  test("defaults to 5000 when PORT is missing or empty", () => {
    assert.equal(validatePort(undefined), DEFAULT_PORT);
    assert.equal(validatePort(null), DEFAULT_PORT);
    assert.equal(validatePort(""), DEFAULT_PORT);
    assert.equal(validatePort("   "), DEFAULT_PORT);
  });

  test("accepts valid integer ports including lower and upper bounds", () => {
    assert.equal(validatePort("5000"), 5000);
    assert.equal(validatePort(8080), 8080);
    assert.equal(validatePort(String(MIN_PORT)), MIN_PORT);
    assert.equal(validatePort(String(MAX_PORT)), MAX_PORT);
    assert.equal(validatePort(" 3000 "), 3000);
  });

  test("rejects non-numeric and fractional PORT values", () => {
    for (const invalid of ["abc", "5000px", "5000.5", "3000.0", "NaN", "Infinity"]) {
      assert.throws(() => validatePort(invalid), /Invalid PORT value.*1024.*65535/);
    }
  });

  test("rejects out-of-range PORT values", () => {
    for (const outOfRange of ["0", "-1", "80", "1023", "65536", "99999"]) {
      assert.throws(() => validatePort(outOfRange), /Invalid PORT value.*1024.*65535/);
    }
  });
});
