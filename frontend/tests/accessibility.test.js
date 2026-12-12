import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, "../src");

function readSrc(relPath) {
  return fs.readFileSync(path.join(srcDir, relPath), "utf8");
}

describe("Modal & Form Accessibility Regression Tests", () => {
  it("Modal.jsx exposes dialog ARIA semantics, accessible close label, and focus management", () => {
    const modal = readSrc("components/ui/Modal.jsx");

    assert.match(modal, /role="dialog"/);
    assert.match(modal, /aria-modal="true"/);
    assert.match(modal, /aria-labelledby=/);
    assert.match(modal, /aria-label="Close modal"/);
    assert.match(modal, /focus-visible:ring-2/);
    assert.match(modal, /previousActiveElementRef/);
    assert.match(modal, /e\.key === "Escape"/);
    assert.match(modal, /e\.key === "Tab"/);
  });

  it("Auth forms (Login, ForgotPassword, ResetPassword) associate labels, expose accessible alerts, and include focus-visible rings", () => {
    const authForms = [
      { file: "pages/auth/Login.jsx", labelIds: ["login-email", "login-password"] },
      { file: "pages/auth/ForgotPassword.jsx", labelIds: ["forgot-email"] },
      { file: "pages/auth/ResetPassword.jsx", labelIds: ["reset-password", "reset-confirm-password"] },
    ];

    for (const { file, labelIds } of authForms) {
      const source = readSrc(file);
      assert.match(source, /role="alert"/, `${file} should expose role="alert" for errors`);
      assert.match(source, /aria-invalid=/, `${file} should expose aria-invalid on inputs`);
      assert.match(source, /focus-visible:ring-2/, `${file} should include visible keyboard focus rings`);

      for (const id of labelIds) {
        assert.match(source, new RegExp(`htmlFor="${id}"`), `${file} missing htmlFor="${id}"`);
        assert.match(source, new RegExp(`id="${id}"`), `${file} missing id="${id}"`);
      }
    }
  });

  it("EventCreate.jsx associates labels with inputs and exposes accessible error alerts", () => {
    const source = readSrc("pages/EventCreate.jsx");
    assert.match(source, /role="alert"/);
    assert.match(source, /focus-visible:ring-2/);

    const expectedIds = [
      "event-title",
      "event-description",
      "event-category",
      "event-type",
      "event-location",
      "event-virtual-link",
      "event-start",
      "event-end",
      "reg-start",
      "reg-end",
      "submission-deadline",
      "max-participants",
    ];

    for (const id of expectedIds) {
      assert.match(source, new RegExp(`htmlFor="${id}"`), `EventCreate.jsx missing htmlFor="${id}"`);
      assert.match(source, new RegExp(`id="${id}"`), `EventCreate.jsx missing id="${id}"`);
    }
  });
});
