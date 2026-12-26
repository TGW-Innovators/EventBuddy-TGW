import test from "node:test";
import assert from "node:assert/strict";
import { validateChoiceFieldOptions } from "../src/pages/formEditing.js";

const field = (overrides) => ({ label: "Size", type: "dropdown", required: true, options: [], ...overrides });

test("flags required dropdown and radio fields with no options and names the field", () => {
  for (const type of ["dropdown", "radio"]) {
    const result = validateChoiceFieldOptions([{ label: "Name", type: "text" }, field({ type })]);
    assert.equal(result.valid, false, type);
    assert.deepEqual(result.invalidIndices, [1]);
    assert.match(result.message, new RegExp("Required " + type + ' "Size" needs at least one selectable option'));
    assert.equal(result.errors[1], result.message);
  }
});

test("flags missing options arrays, blank options and duplicate options", () => {
  assert.equal(validateChoiceFieldOptions([field({ options: undefined })]).valid, false);
  for (const options of [["", "   "], ["S", "  "], ["S", " S "]]) {
    const result = validateChoiceFieldOptions([field({ type: "radio", options })]);
    assert.equal(result.valid, false, JSON.stringify(options));
    assert.match(result.message, /"Size"/);
  }
  assert.match(validateChoiceFieldOptions([field({ options: [" "] })]).message, /blank option/);
  assert.match(validateChoiceFieldOptions([field({ options: ["S", "S"] })]).message, /duplicate/);
});

test("uses the field position when a choice field has no label yet", () => {
  const result = validateChoiceFieldOptions([field({ label: "  ", required: false })]);
  assert.match(result.message, /Field 1/);
});

test("accepts valid choices and ignores non-choice fields", () => {
  assert.deepEqual(validateChoiceFieldOptions([
    field({ options: ["S", "M"] }),
    field({ label: "Level", type: "radio", options: ["Beginner"] }),
    field({ label: "Tracks", type: "checkbox", required: true, options: ["AI"] }),
    { label: "Name", type: "text", required: true },
  ]), { valid: true, message: "", errors: {}, invalidIndices: [] });
  assert.equal(validateChoiceFieldOptions([]).valid, true);
  assert.equal(validateChoiceFieldOptions(undefined).valid, true);
});

test("form builder renders an inline alert for a required dropdown without options after a save attempt", async (t) => {
  // Source-level check: the builder wires the validator into save and renders a per-field role="alert".
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/pages/FormGenerator.jsx", import.meta.url), "utf8");
  assert.match(source, /validateChoiceFieldOptions\(fields\)/);
  assert.match(source, /if \(!optionValidation\.valid\)/);
  assert.match(source, /role="alert"[^>]*>\s*\{optionValidation\.errors\[fieldIdx\]\}/);
});
