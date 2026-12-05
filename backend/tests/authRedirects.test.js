const { test, describe } = require("node:test");
const assert = require("node:assert");
const { getDashboardPathForRole } = require("../utils/authRedirects");

describe("OAuth & Email Role Redirect Mapping", () => {
  test("maps each role to a valid frontend route", () => {
    assert.strictEqual(getDashboardPathForRole("admin"), "/admin");
    assert.strictEqual(getDashboardPathForRole("organizer"), "/organizer");
    assert.strictEqual(getDashboardPathForRole("judge"), "/profile");
    assert.strictEqual(getDashboardPathForRole("participant"), "/participant");
  });

  test("falls back to participant route for missing or unknown roles", () => {
    assert.strictEqual(getDashboardPathForRole("unknown"), "/participant");
    assert.strictEqual(getDashboardPathForRole(undefined), "/participant");
    assert.strictEqual(getDashboardPathForRole(null), "/participant");
  });
});
