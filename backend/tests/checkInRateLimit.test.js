const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const registrationsRouter = require("../routes/registrations");
const { protect } = require("../middlewares/auth");

// Every check in endpoint performs database work, so each one must run the
// rate limiter before authentication, matching the auth and AI route
// limiters elsewhere in the backend.
const CHECK_IN_ROUTES = [
  ["get", "/event/:eventId/check-in/roster"],
  ["get", "/event/:eventId/check-in/export"],
  ["post", "/event/:eventId/check-in"],
  ["delete", "/event/:eventId/check-in"],
  ["post", "/event/:eventId/check-in/volunteers"],
  ["delete", "/event/:eventId/check-in/volunteers/:email"],
];

describe("check in rate limiting", () => {
  for (const [method, path] of CHECK_IN_ROUTES) {
    test(`${method.toUpperCase()} ${path} is rate limited before auth`, () => {
      const layer = registrationsRouter.stack.find(
        ({ route }) => route?.path === path && route.methods[method]
      );
      assert.ok(layer, `route not found: ${method} ${path}`);
      const handles = layer.route.stack.map(({ handle }) => handle);
      assert.ok(handles.length >= 3, "limiter, protect and handler expected");
      assert.notEqual(handles[0], protect, "first middleware must be the limiter");
      assert.equal(handles[1], protect, "auth must run after the limiter");
    });
  }
});
