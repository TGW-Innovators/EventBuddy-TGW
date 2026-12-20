const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const packageJson = require("../package.json");

const BACKEND_DIR = path.join(__dirname, "..");
const DOCS = {
  "README.md": fs.readFileSync(path.join(BACKEND_DIR, "..", "README.md"), "utf8"),
  "backend/README.md": fs.readFileSync(path.join(BACKEND_DIR, "README.md"), "utf8"),
};

// Backend dependencies whose major version is written in the docs,
// and the docs that must mention them as "<Label> <major>".
const DOCUMENTED_DEPENDENCIES = [
  { label: "Express", pkg: "express", docs: ["README.md", "backend/README.md"] },
  { label: "Mongoose", pkg: "mongoose", docs: ["README.md", "backend/README.md"] },
  { label: "Socket.IO", pkg: "socket.io", docs: ["README.md", "backend/README.md"] },
  { label: "Multer", pkg: "multer", docs: ["README.md", "backend/README.md"] },
  { label: "Zod", pkg: "zod", docs: ["backend/README.md"] },
];

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function declaredMajor(pkg) {
  const range = packageJson.dependencies[pkg];
  assert.ok(range, `${pkg} is missing from backend/package.json dependencies`);
  const match = range.match(/(\d+)\./);
  assert.ok(match, `Cannot read a major version from "${range}" for ${pkg}`);
  return match[1];
}

describe("Documented backend dependency versions", () => {
  for (const { label, pkg, docs } of DOCUMENTED_DEPENDENCIES) {
    test(`${label} major version in docs matches backend/package.json`, () => {
      const expected = declaredMajor(pkg);
      const pattern = new RegExp(`${escapeRegExp(label)} v?(\\d+)\\b`, "g");

      for (const docName of docs) {
        const found = [...DOCS[docName].matchAll(pattern)].map((m) => m[1]);
        assert.ok(found.length > 0, `${docName} should mention "${label} <major version>"`);
        for (const major of found) {
          assert.equal(
            major,
            expected,
            `${docName} documents ${label} ${major}, but backend/package.json declares "${packageJson.dependencies[pkg]}"`
          );
        }
      }
    });
  }
});
