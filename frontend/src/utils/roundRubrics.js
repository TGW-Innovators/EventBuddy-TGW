export const ROUND_RUBRIC_TARGET_TOTAL_WEIGHT = 100;
export const ROUND_RUBRIC_WEIGHT_TOLERANCE = 1;
export const ROUND_RUBRIC_MAX_NAME_LENGTH = 100;
export const ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH = 500;

/**
 * Create a clean blank round rubric criterion row without extraneous UI keys.
 * @returns {{ name: string, weight: number, description: string }}
 */
export function createEmptyCriterion() {
  return {
    name: "",
    weight: 0,
    description: "",
  };
}

/**
 * Deep-clone rubric criteria into clean objects without DB/UI metadata such as _id.
 * @param {Array<object>} rubrics
 * @returns {Array<{ name: string, weight: number|string, description: string }>}
 */
export function cloneRoundRubrics(rubrics) {
  if (!Array.isArray(rubrics)) return [];

  return rubrics.map((criterion) => ({
    name: typeof criterion?.name === "string" ? criterion.name : "",
    weight:
      criterion?.weight === undefined || criterion?.weight === null
        ? 0
        : criterion.weight,
    description:
      typeof criterion?.description === "string" ? criterion.description : "",
  }));
}

/**
 * Return a new array with the criterion at fromIndex moved to toIndex.
 * Does not mutate the input array.
 * @param {Array<object>} rubrics
 * @param {number} fromIndex
 * @param {number} toIndex
 * @returns {Array<object>}
 */
export function reorderRoundRubrics(rubrics, fromIndex, toIndex) {
  if (!Array.isArray(rubrics)) return [];

  const copy = rubrics.slice();
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= copy.length ||
    toIndex < 0 ||
    toIndex >= copy.length ||
    fromIndex === toIndex
  ) {
    return copy;
  }

  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved);
  return copy;
}

/**
 * Parse a raw criterion weight (number or trimmed numeric string) safely.
 * Returns null for empty, whitespace, NaN, or non-finite values.
 * @param {unknown} rawWeight
 * @returns {number|null}
 */
function parseCriterionWeight(rawWeight) {
  if (typeof rawWeight === "number") {
    return Number.isFinite(rawWeight) ? rawWeight : null;
  }

  if (typeof rawWeight === "string") {
    const trimmed = rawWeight.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

/**
 * Round floating-point sums cleanly to avoid IEEE-754 noise (e.g. 33.33 + 33.33 + 33.34).
 * @param {number} value
 * @returns {number}
 */
function roundWeightDisplay(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Calculate total weight across rubric criteria, handling finite numbers and numeric strings.
 * Invalid/non-numeric entries contribute 0 to keep UI display stable.
 * @param {Array<object>} rubrics
 * @returns {number}
 */
export function calculateRoundRubricTotalWeight(rubrics) {
  if (!Array.isArray(rubrics) || rubrics.length === 0) return 0;

  const total = rubrics.reduce((sum, criterion) => {
    const parsed = parseCriterionWeight(criterion?.weight);
    return sum + (parsed !== null ? parsed : 0);
  }, 0);

  return roundWeightDisplay(total);
}

/**
 * Validate custom round rubrics against the shared backend contract.
 * Empty array [] is valid and represents fallback to event/default rubrics.
 * @param {Array<object>} rubrics
 * @returns {{
 *   valid: boolean,
 *   errorsByField: Record<string, string>,
 *   fieldErrorsList: Array<{ field: string, message: string }>,
 *   totalWeight: number,
 *   normalizedRubrics: Array<{ name: string, description: string, weight: number }>
 * }}
 */
export function validateRoundRubrics(rubrics) {
  if (rubrics === undefined || rubrics === null) {
    return {
      valid: true,
      errorsByField: {},
      fieldErrorsList: [],
      totalWeight: 0,
      normalizedRubrics: [],
    };
  }

  if (!Array.isArray(rubrics)) {
    const message = "Rubrics must be provided as a list of criteria.";
    return {
      valid: false,
      errorsByField: { rubrics: message },
      fieldErrorsList: [{ field: "rubrics", message }],
      totalWeight: 0,
      normalizedRubrics: [],
    };
  }

  if (rubrics.length === 0) {
    return {
      valid: true,
      errorsByField: {},
      fieldErrorsList: [],
      totalWeight: 0,
      normalizedRubrics: [],
    };
  }

  const errorsByField = {};
  const fieldErrorsList = [];
  const seenNames = new Set();
  const normalizedRubrics = [];

  const addError = (field, message) => {
    if (!errorsByField[field]) {
      errorsByField[field] = message;
    }
    fieldErrorsList.push({ field, message });
  };

  rubrics.forEach((criterion, index) => {
    const rawName = typeof criterion?.name === "string" ? criterion.name.trim() : "";
    if (typeof criterion?.name !== "string" || rawName.length === 0) {
      addError(`rubrics.${index}.name`, "Criterion name is required.");
    } else if (rawName.length > ROUND_RUBRIC_MAX_NAME_LENGTH) {
      addError(
        `rubrics.${index}.name`,
        `Criterion name cannot exceed ${ROUND_RUBRIC_MAX_NAME_LENGTH} characters.`
      );
    } else {
      const normalizedKey = rawName.toLowerCase();
      if (seenNames.has(normalizedKey)) {
        addError(
          `rubrics.${index}.name`,
          "Duplicate criterion name. Each criterion must be unique."
        );
      } else {
        seenNames.add(normalizedKey);
      }
    }

    let trimmedDescription = "";
    if (
      criterion?.description !== undefined &&
      criterion?.description !== null &&
      typeof criterion.description !== "string"
    ) {
      addError(
        `rubrics.${index}.description`,
        "Criterion description must be text."
      );
    } else {
      trimmedDescription =
        typeof criterion?.description === "string"
          ? criterion.description.trim()
          : "";
      if (trimmedDescription.length > ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH) {
        addError(
          `rubrics.${index}.description`,
          `Criterion description cannot exceed ${ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH} characters.`
        );
      }
    }

    const parsedWeight = parseCriterionWeight(criterion?.weight);
    if (parsedWeight === null) {
      addError(
        `rubrics.${index}.weight`,
        "Weight must be a valid number between 0 and 100."
      );
    } else if (parsedWeight < 0 || parsedWeight > 100) {
      addError(
        `rubrics.${index}.weight`,
        "Weight must be between 0 and 100."
      );
    }

    normalizedRubrics.push({
      name: rawName,
      description: trimmedDescription,
      weight: parsedWeight !== null ? parsedWeight : 0,
    });
  });

  const totalWeight = calculateRoundRubricTotalWeight(rubrics);
  if (
    Math.abs(totalWeight - ROUND_RUBRIC_TARGET_TOTAL_WEIGHT) >
    ROUND_RUBRIC_WEIGHT_TOLERANCE
  ) {
    addError(
      "rubrics",
      `Total rubric weight must equal ${ROUND_RUBRIC_TARGET_TOTAL_WEIGHT}% (±${ROUND_RUBRIC_WEIGHT_TOLERANCE}%). Current total: ${totalWeight}%.`
    );
  }

  return {
    valid: fieldErrorsList.length === 0,
    errorsByField,
    fieldErrorsList,
    totalWeight,
    normalizedRubrics,
  };
}

/**
 * Convert editor rubric state into a clean API payload [{ name, description, weight }] or [].
 * @param {Array<object>} rubrics
 * @returns {Array<{ name: string, description: string, weight: number }>}
 */
export function serializeRoundRubricsPayload(rubrics) {
  if (!Array.isArray(rubrics) || rubrics.length === 0) {
    return [];
  }

  const { normalizedRubrics } = validateRoundRubrics(rubrics);
  return normalizedRubrics.map(({ name, description, weight }) => ({
    name,
    description,
    weight,
  }));
}

/**
 * Map backend validation error payloads ({ errors: [{ field, message }] })
 * into a field-keyed map for RoundRubricEditor inline highlighting.
 * @param {{ errors?: Array<{ field?: string, message?: string }> }|null|undefined} errorData
 * @returns {Record<string, string>}
 */
export function mapRoundRubricServerErrors(errorData) {
  const errors = errorData?.errors;
  if (!Array.isArray(errors)) return {};

  const errorsByField = {};
  for (const item of errors) {
    if (typeof item?.field !== "string" || typeof item?.message !== "string") {
      continue;
    }

    const field = item.field.trim().replace(/\[(\d+)\]/g, ".$1");
    const message = item.message.trim();
    if (!message) continue;

    if (field === "rubrics" || field.startsWith("rubrics.")) {
      if (!errorsByField[field]) {
        errorsByField[field] = message;
      }
    }
  }

  return errorsByField;
}
