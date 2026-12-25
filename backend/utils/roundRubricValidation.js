const ROUND_RUBRIC_MAX_NAME_LENGTH = 100;
const ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH = 500;
const ROUND_RUBRIC_WEIGHT_TOLERANCE = 1;
const ROUND_RUBRIC_TARGET_TOTAL_WEIGHT = 100;

function isPlainRubricObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp)
  );
}

function parseRubricWeight(rawWeight) {
  let parsed = null;

  if (typeof rawWeight === "number") {
    parsed = rawWeight;
  } else if (typeof rawWeight === "string") {
    const trimmed = rawWeight.trim();
    if (trimmed === "") {
      return null;
    }
    parsed = Number(trimmed);
  } else {
    return null;
  }

  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return null;
  }

  return parsed;
}

function normalizeTotalWeight(rawTotal) {
  return Math.round(rawTotal * 1e6) / 1e6;
}

/**
 * Validate and normalize an optional round rubrics array.
 *
 * - `undefined` returns `{ valid: true, value: undefined, errors: [] }` (omitted).
 * - `[]` returns `{ valid: true, value: [], errors: [], totalWeight: 0 }` (cleared).
 * - Non-empty arrays validate item structure, required trimmed unique names,
 *   optional trimmed descriptions, finite 0..100 weights, and total weight within 100 ± 1%.
 */
function validateAndNormalizeRoundRubrics(rubrics) {
  if (rubrics === undefined) {
    return { valid: true, value: undefined, errors: [] };
  }

  if (!Array.isArray(rubrics)) {
    return {
      valid: false,
      value: undefined,
      errors: [
        {
          field: "rubrics",
          message: "Rubrics must be an array of criteria.",
        },
      ],
    };
  }

  if (rubrics.length === 0) {
    return { valid: true, value: [], errors: [], totalWeight: 0 };
  }

  const errors = [];
  const normalized = [];
  const seenNames = new Set();
  let rawTotalWeight = 0;
  let allWeightsValid = true;

  for (let index = 0; index < rubrics.length; index++) {
    const item = rubrics[index];

    if (!isPlainRubricObject(item)) {
      allWeightsValid = false;
      errors.push({
        field: `rubrics.${index}`,
        message: "Each rubric criterion must be an object.",
      });
      continue;
    }

    let trimmedName = "";
    if (typeof item.name !== "string" || item.name.trim().length === 0) {
      errors.push({
        field: `rubrics.${index}.name`,
        message: "Criterion name is required.",
      });
    } else {
      trimmedName = item.name.trim();
      if (trimmedName.length > ROUND_RUBRIC_MAX_NAME_LENGTH) {
        errors.push({
          field: `rubrics.${index}.name`,
          message: `Criterion name cannot exceed ${ROUND_RUBRIC_MAX_NAME_LENGTH} characters.`,
        });
      }

      const nameKey = trimmedName.toLowerCase();
      if (seenNames.has(nameKey)) {
        errors.push({
          field: `rubrics.${index}.name`,
          message: "Criterion names must be unique (case-insensitive).",
        });
      } else {
        seenNames.add(nameKey);
      }
    }

    let trimmedDescription = "";
    if (item.description !== undefined && item.description !== null) {
      if (typeof item.description !== "string") {
        errors.push({
          field: `rubrics.${index}.description`,
          message: "Criterion description must be a string.",
        });
      } else {
        trimmedDescription = item.description.trim();
        if (trimmedDescription.length > ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH) {
          errors.push({
            field: `rubrics.${index}.description`,
            message: `Criterion description cannot exceed ${ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH} characters.`,
          });
        }
      }
    }

    const numericWeight = parseRubricWeight(item.weight);
    if (numericWeight === null) {
      allWeightsValid = false;
      errors.push({
        field: `rubrics.${index}.weight`,
        message: "Criterion weight must be a finite number between 0 and 100.",
      });
    } else {
      rawTotalWeight += numericWeight;
    }

    normalized.push({
      name: trimmedName,
      description: trimmedDescription,
      weight: numericWeight,
    });
  }

  let totalWeight;
  if (allWeightsValid) {
    totalWeight = normalizeTotalWeight(rawTotalWeight);
    if (
      Math.abs(totalWeight - ROUND_RUBRIC_TARGET_TOTAL_WEIGHT) >
      ROUND_RUBRIC_WEIGHT_TOLERANCE
    ) {
      errors.push({
        field: "rubrics",
        message: `Total rubric weight must equal 100% (±1%). Current total: ${totalWeight}%.`,
      });
    }
  }

  if (errors.length > 0) {
    return {
      valid: false,
      value: undefined,
      errors,
      ...(totalWeight !== undefined && { totalWeight }),
    };
  }

  return {
    valid: true,
    value: normalized,
    errors: [],
    totalWeight,
  };
}

module.exports = {
  ROUND_RUBRIC_MAX_NAME_LENGTH,
  ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH,
  ROUND_RUBRIC_WEIGHT_TOLERANCE,
  ROUND_RUBRIC_TARGET_TOTAL_WEIGHT,
  validateAndNormalizeRoundRubrics,
};
