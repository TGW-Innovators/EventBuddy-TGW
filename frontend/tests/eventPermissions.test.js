import { test } from "node:test";
import assert from "node:assert/strict";
import { canManageEvent } from "../src/utils/eventPermissions.js";

const event = { organizer: { _id: "owner-1", name: "Owner" } };

test("the owning organizer can manage a populated or raw event", () => {
  const owner = { id: "owner-1", role: "organizer" };
  assert.equal(canManageEvent(owner, event), true);
  assert.equal(canManageEvent(owner, { organizer: "owner-1" }), true);
});

test("an admin can manage any event", () => {
  assert.equal(canManageEvent({ id: "admin-1", role: "admin" }, event), true);
});

test("other organizers and non-organizer roles cannot manage the event", () => {
  assert.equal(canManageEvent({ id: "owner-2", role: "organizer" }, event), false);
  for (const role of ["participant", "judge"]) {
    assert.equal(canManageEvent({ id: "user-1", role }, event), false);
    // The API requires the organizer role even for the recorded owner.
    assert.equal(canManageEvent({ id: "owner-1", role }, event), false);
  }
});

test("missing users, events and IDs never grant access", () => {
  assert.equal(canManageEvent(null, event), false);
  assert.equal(canManageEvent({ id: "admin-1", role: "admin" }, null), false);
  assert.equal(canManageEvent({ role: "organizer" }, {}), false);
});
