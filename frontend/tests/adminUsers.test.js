import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_USERS_PAGE_SIZE,
  buildAdminUsersQuery,
  mergeAdminUserPage,
} from "../src/utils/adminUsers.js";

test("admin user pages append without duplicating accounts", () => {
  assert.equal(ADMIN_USERS_PAGE_SIZE, 10);
  const merged = mergeAdminUserPage(
    [{ _id: "u2" }, { _id: "u1" }],
    [{ _id: "u1" }, { _id: "u0" }]
  );
  assert.deepEqual(
    merged.map((user) => user._id),
    ["u2", "u1", "u0"]
  );
});

test("admin user queries omit blank search and role filters", () => {
  assert.deepEqual(buildAdminUsersQuery({ page: 2, search: "  ", role: "" }), {
    page: 2,
    limit: 10,
  });
  assert.deepEqual(buildAdminUsersQuery({ page: 1, search: " ada ", role: "judge" }), {
    page: 1,
    limit: 10,
    q: "ada",
    role: "judge",
  });
});
