import { test, describe } from "node:test";
import assert from "node:assert";
import { getDashboardPathForRole, getSafeRedirectPath } from "../src/utils/authRedirect.js";

describe("Frontend authRedirect Helpers", () => {
  test("getSafeRedirectPath allows relative in-app paths", () => {
    assert.strictEqual(getSafeRedirectPath("/organizer", "/"), "/organizer");
    assert.strictEqual(getSafeRedirectPath("/participant", "/"), "/participant");
    assert.strictEqual(getSafeRedirectPath(" /events/123?tab=chat ", "/"), "/events/123?tab=chat");
    assert.strictEqual(getSafeRedirectPath("/events/123?tab=chat#details", "/"), "/events/123?tab=chat#details");
    assert.strictEqual(getSafeRedirectPath("/events/123?next=%2Fprofile", "/"), "/events/123?next=%2Fprofile");
    assert.strictEqual(
      getSafeRedirectPath("/participant/events", "/", "https://app.eventbuddy.test"),
      "/participant/events"
    );
  });

  test("getSafeRedirectPath rejects external, protocol-relative, backslash, encoded, and empty redirects", () => {
    assert.strictEqual(getSafeRedirectPath("https://evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("http://evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("//evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("///evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/\\evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("\\evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/foo\\bar", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%5cevil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%5Cevil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%255cevil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%2fevil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%2F/evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%2f%2fevil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%252f%252fevil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("%2f%2fevil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/\t/evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("/%09/evil.com", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("javascript:alert(1)", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath("", "/participant"), "/participant");
    assert.strictEqual(getSafeRedirectPath(null, "/participant"), "/participant");
  });

  test("getDashboardPathForRole maps roles to valid App.jsx routes", () => {
    assert.strictEqual(getDashboardPathForRole("admin"), "/admin");
    assert.strictEqual(getDashboardPathForRole("organizer"), "/organizer");
    assert.strictEqual(getDashboardPathForRole("judge"), "/profile");
    assert.strictEqual(getDashboardPathForRole("participant"), "/participant");
    assert.strictEqual(getDashboardPathForRole("other"), "/participant");
  });
});
