const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const BACKEND_ROOT = path.resolve(__dirname, "..");

const FILES_TO_CHECK = [
  "routes/events.js",
  "routes/announcements.js",
  "routes/community.js",
  "socket/index.js",
];

describe("Confirmed team member registration access filters", () => {
  test("affected routes and socket authorization do not query unstatused teamMembers.user or teamMembers.email", () => {
    for (const relPath of FILES_TO_CHECK) {
      const content = fs.readFileSync(path.join(BACKEND_ROOT, relPath), "utf8");
      const lines = content.split("\n");
      const violations = [];
      lines.forEach((line, index) => {
        if (line.includes('"teamMembers.user"')) {
          violations.push(`${relPath}:${index + 1}: ${line.trim()}`);
        }
        // Only check Registration queries (not Submission shortlist queries)
        if (line.includes('"teamMembers.email"')) {
          const context = lines.slice(Math.max(0, index - 10), index + 1).join("\n");
          if (context.includes("Registration.findOne") || context.includes("regQuery")) {
            violations.push(`${relPath}:${index + 1}: ${line.trim()}`);
          }
        }
      });
      assert.deepStrictEqual(
        violations,
        [],
        `Found Registration queries matching teamMembers without status: "accepted":\n${violations.join("\n")}`
      );
    }
  });

  test("affected routes and socket authorization use $elemMatch with status: 'accepted'", () => {
    for (const relPath of FILES_TO_CHECK) {
      const content = fs.readFileSync(path.join(BACKEND_ROOT, relPath), "utf8");
      assert.ok(
        content.includes('teamMembers: { $elemMatch: { user:') &&
          content.includes('status: "accepted"'),
        `${relPath} should match accepted teamMembers using $elemMatch`
      );
    }
  });
});
