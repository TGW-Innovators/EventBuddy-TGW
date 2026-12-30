import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH,
  ROUND_RUBRIC_MAX_NAME_LENGTH,
  ROUND_RUBRIC_TARGET_TOTAL_WEIGHT,
  ROUND_RUBRIC_WEIGHT_TOLERANCE,
  calculateRoundRubricTotalWeight,
  cloneRoundRubrics,
  createEmptyCriterion,
  mapRoundRubricServerErrors,
  reorderRoundRubrics,
  serializeRoundRubricsPayload,
  validateRoundRubrics,
} from "../src/utils/roundRubrics.js";

test("createEmptyCriterion returns a fresh blank criterion without extra keys", () => {
  const first = createEmptyCriterion();
  const second = createEmptyCriterion();

  assert.deepEqual(first, { name: "", weight: 0, description: "" });
  assert.notEqual(first, second);
  assert.equal("_id" in first, false);
});

test("cloneRoundRubrics strips _id/UI metadata, normalizes defaults, and clones deeply", () => {
  assert.deepEqual(cloneRoundRubrics(null), []);
  assert.deepEqual(cloneRoundRubrics(undefined), []);
  assert.deepEqual(cloneRoundRubrics({}), []);

  const original = [
    { _id: "db-1", uiKey: "k-1", name: "Innovation", weight: 40, description: "Novel idea" },
    { _id: "db-2", name: "Execution", weight: null, description: 123 },
    { name: 99, weight: "60" },
  ];

  const cloned = cloneRoundRubrics(original);
  assert.deepEqual(cloned, [
    { name: "Innovation", weight: 40, description: "Novel idea" },
    { name: "Execution", weight: 0, description: "" },
    { name: "", weight: "60", description: "" },
  ]);

  assert.equal("_id" in cloned[0], false);
  assert.equal("uiKey" in cloned[0], false);

  cloned[0].name = "Mutated";
  assert.equal(original[0].name, "Innovation");
});

test("reorderRoundRubrics reorders safely without mutating the source array", () => {
  assert.deepEqual(reorderRoundRubrics(null, 0, 1), []);

  const items = [
    { name: "A", weight: 30, description: "" },
    { name: "B", weight: 30, description: "" },
    { name: "C", weight: 40, description: "" },
  ];
  const snapshot = structuredClone(items);

  const movedDown = reorderRoundRubrics(items, 0, 2);
  assert.deepEqual(
    movedDown.map((item) => item.name),
    ["B", "C", "A"]
  );
  assert.deepEqual(items, snapshot);

  const movedUp = reorderRoundRubrics(movedDown, 2, 1);
  assert.deepEqual(
    movedUp.map((item) => item.name),
    ["B", "A", "C"]
  );

  // Out-of-bounds, negative, non-integer, and same-index calls return a new shallow copy unchanged.
  for (const [from, to] of [
    [-1, 1],
    [0, -1],
    [0, 3],
    [3, 0],
    [0.5, 1],
    [1, 1.5],
    [1, 1],
  ]) {
    const unchanged = reorderRoundRubrics(items, from, to);
    assert.deepEqual(unchanged, snapshot);
    assert.notEqual(unchanged, items);
  }
});

test("calculateRoundRubricTotalWeight sums integers, IEEE-754 decimals, strings, and ignores invalid values", () => {
  assert.equal(calculateRoundRubricTotalWeight([]), 0);
  assert.equal(calculateRoundRubricTotalWeight(null), 0);

  assert.equal(
    calculateRoundRubricTotalWeight([{ weight: 40 }, { weight: 60 }]),
    100
  );

  assert.equal(
    calculateRoundRubricTotalWeight([
      { weight: 33.33 },
      { weight: 33.33 },
      { weight: 33.34 },
    ]),
    100
  );

  assert.equal(
    calculateRoundRubricTotalWeight([
      { weight: " 25.5 " },
      { weight: "74.5" },
    ]),
    100
  );

  assert.equal(
    calculateRoundRubricTotalWeight([
      { weight: "" },
      { weight: "   " },
      { weight: "abc" },
      { weight: Number.NaN },
      { weight: Number.POSITIVE_INFINITY },
      { weight: Number.NEGATIVE_INFINITY },
      { weight: null },
      { weight: undefined },
      { weight: {} },
      { weight: 42 },
    ]),
    42
  );
});

test("validateRoundRubrics treats empty/nullish lists as valid fallback and rejects non-arrays", () => {
  for (const emptyInput of [[], null, undefined]) {
    const result = validateRoundRubrics(emptyInput);
    assert.equal(result.valid, true);
    assert.deepEqual(result.errorsByField, {});
    assert.deepEqual(result.fieldErrorsList, []);
    assert.equal(result.totalWeight, 0);
    assert.deepEqual(result.normalizedRubrics, []);
  }

  const nonArray = validateRoundRubrics("not-an-array");
  assert.equal(nonArray.valid, false);
  assert.ok(nonArray.errorsByField.rubrics);
});

test("validateRoundRubrics detects blank, over-length, and case-insensitive duplicate names and descriptions", () => {
  const blank = validateRoundRubrics([
    { name: "   ", weight: 100, description: "" },
  ]);
  assert.equal(blank.valid, false);
  assert.equal(blank.errorsByField["rubrics.0.name"], "Criterion name is required.");

  const duplicate = validateRoundRubrics([
    { name: "Technical Depth", weight: 50, description: "" },
    { name: "  technical depth ", weight: 50, description: "" },
  ]);
  assert.equal(duplicate.valid, false);
  assert.equal(
    duplicate.errorsByField["rubrics.1.name"],
    "Duplicate criterion name. Each criterion must be unique."
  );

  const longName = "x".repeat(ROUND_RUBRIC_MAX_NAME_LENGTH + 1);
  const longDesc = "y".repeat(ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH + 1);
  const overLength = validateRoundRubrics([
    { name: longName, weight: 100, description: longDesc },
  ]);
  assert.equal(overLength.valid, false);
  assert.ok(overLength.errorsByField["rubrics.0.name"]);
  assert.ok(overLength.errorsByField["rubrics.0.description"]);

  const nonStringDesc = validateRoundRubrics([
    { name: "Design", weight: 100, description: 42 },
  ]);
  assert.equal(nonStringDesc.valid, false);
  assert.equal(
    nonStringDesc.errorsByField["rubrics.0.description"],
    "Criterion description must be text."
  );
});

test("validateRoundRubrics validates individual weights and total weight tolerance boundaries", () => {
  for (const badWeight of ["", "abc", Number.NaN, Number.POSITIVE_INFINITY]) {
    const res = validateRoundRubrics([{ name: "Quality", weight: badWeight, description: "" }]);
    assert.equal(res.valid, false);
    assert.equal(
      res.errorsByField["rubrics.0.weight"],
      "Weight must be a valid number between 0 and 100."
    );
  }

  for (const outOfRange of [-0.1, 100.1]) {
    const res = validateRoundRubrics([{ name: "Quality", weight: outOfRange, description: "" }]);
    assert.equal(res.valid, false);
    assert.equal(
      res.errorsByField["rubrics.0.weight"],
      "Weight must be between 0 and 100."
    );
  }

  // Valid boundaries: 99, 100, 101 (target 100 +/- 1).
  assert.equal(ROUND_RUBRIC_TARGET_TOTAL_WEIGHT, 100);
  assert.equal(ROUND_RUBRIC_WEIGHT_TOLERANCE, 1);

  for (const [w1, w2] of [
    [50, 49],
    [50, 50],
    [50, 51],
  ]) {
    const res = validateRoundRubrics([
      { name: "Criterion A", weight: w1, description: "" },
      { name: "Criterion B", weight: w2, description: "" },
    ]);
    assert.equal(res.valid, true, `expected total ${w1 + w2} to be valid`);
    assert.equal(res.totalWeight, w1 + w2);
  }

  // Invalid boundaries: 98.9 and 101.1.
  for (const [w1, w2] of [
    [50, 48.9],
    [50, 51.1],
  ]) {
    const res = validateRoundRubrics([
      { name: "Criterion A", weight: w1, description: "" },
      { name: "Criterion B", weight: w2, description: "" },
    ]);
    assert.equal(res.valid, false, `expected total ${w1 + w2} to be invalid`);
    assert.ok(res.errorsByField.rubrics);
  }
});

test("serializeRoundRubricsPayload produces clean trimmed [{ name, description, weight }] or []", () => {
  assert.deepEqual(serializeRoundRubricsPayload([]), []);
  assert.deepEqual(serializeRoundRubricsPayload(null), []);

  const payload = serializeRoundRubricsPayload([
    { _id: "r1", uiKey: "u1", name: "  Innovation  ", description: "  Novelty ", weight: "33.33" },
    { _id: "r2", name: "Impact", description: "", weight: 33.33 },
    { name: "Execution", description: "  Code  ", weight: "33.34" },
  ]);

  assert.deepEqual(payload, [
    { name: "Innovation", description: "Novelty", weight: 33.33 },
    { name: "Impact", description: "", weight: 33.33 },
    { name: "Execution", description: "Code", weight: 33.34 },
  ]);
  assert.equal("_id" in payload[0], false);
  assert.equal("uiKey" in payload[0], false);
});

test("mapRoundRubricServerErrors maps dot and bracket rubric error fields and ignores unrelated fields", () => {
  assert.deepEqual(mapRoundRubricServerErrors(null), {});
  assert.deepEqual(mapRoundRubricServerErrors(undefined), {});
  assert.deepEqual(mapRoundRubricServerErrors({}), {});

  const mapped = mapRoundRubricServerErrors({
    errors: [
      { field: "name", message: "Round name is required" },
      { field: "rubrics", message: "Total weight must be 100%" },
      { field: "rubrics.0.name", message: "Name is required" },
      { field: "rubrics[0].name", message: "Duplicate message ignored" },
      { field: "rubrics[1].weight", message: "Weight must be <= 100" },
      { field: "rubrics[2].description", message: "Description too long" },
      { field: "rubrics[3].name", message: "   " },
      { field: 123, message: "bad" },
    ],
  });

  assert.deepEqual(mapped, {
    rubrics: "Total weight must be 100%",
    "rubrics.0.name": "Name is required",
    "rubrics.1.weight": "Weight must be <= 100",
    "rubrics.2.description": "Description too long",
  });
});
