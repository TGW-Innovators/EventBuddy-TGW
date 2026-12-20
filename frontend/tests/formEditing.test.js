import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { editableFields, formUpdate, validateFieldLabels } from "../src/pages/formEditing.js";

test("edits use a separate copy, preserve version and omit unchanged fields", () => {
  const form = { __v: 3, fields: [{ _id: "key", label: "Choose", options: ["A"] }] };
  const fields = editableFields(form);
  assert.deepEqual(formUpdate(form, { title: "New", fields }), { title: "New", version: 3 });
  fields[0].options.push("B");
  assert.deepEqual(form.fields[0].options, ["A"]);
  assert.deepEqual(formUpdate(form, { fields }).fields, [{ label: "Choose", options: ["A", "B"] }]);
});

test("organizers can close or publish, and archived forms have no mutation actions", async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const { default: Actions } = await vite.ssrLoadModule("/src/pages/FormActions.jsx");
  const render = form => renderToStaticMarkup(React.createElement(Actions, { form }));
  assert.match(render({ isPublished: true }), /Edit.*Close.*Archive/);
  assert.match(render({ isPublished: false }), /Edit.*Publish.*Archive/);
  assert.equal(render({ archivedAt: "2026-12-17" }), "");
});

test("rejects missing, whitespace-only, duplicate and reserved field labels", () => {
  for (const labels of [["New Field", "New Field"], [" Name ", "Name"], ["", "Email"], ["   ", "Email"], ["constructor"], ["__proto__"]]) {
    const result = validateFieldLabels(labels.map(label => ({ label })));
    assert.equal(result.valid, false, labels.join(", "));
    assert.ok(result.message);
    assert.ok(result.invalidIndices.length);
  }
});

test("accepts trimmed unique labels, matching server answer keys", () => {
  assert.deepEqual(validateFieldLabels([{ label: " Name " }, { label: "Email" }]), {
    valid: true, message: "", invalidIndices: [],
  });
});
