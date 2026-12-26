// Keep the saved row immutable while editing nested fields and options.
export function editableFields(form) {
  return form.fields.map(({ _id, ...field }) => ({
    ...field, options: [...(field.options || [])],
  }));
}

export function formUpdate(form, values) {
  const { fields, ...metadata } = values;
  const update = { ...metadata, version: form.__v };
  if (JSON.stringify(fields) !== JSON.stringify(editableFields(form))) {
    update.fields = fields;
  }
  return update;
}

// Answer keys are derived from labels. Validate them before saving or publishing.
export function validateFieldLabels(fields) {
  if (!Array.isArray(fields) || fields.length === 0) {
    return { valid: false, message: "Form must have at least one field.", invalidIndices: [] };
  }

  const invalidIndices = new Set();
  const seen = new Map();
  let message = "";
  fields.forEach((field, index) => {
    const label = typeof field?.label === "string" ? field.label.trim() : "";
    if (!label) {
      invalidIndices.add(index);
      if (!message) message = `Field ${index + 1} needs a label. Enter a unique label before saving.`;
    } else if (Object.prototype.hasOwnProperty.call(Object.prototype, label)) {
      invalidIndices.add(index);
      if (!message) message = `"${label}" is reserved. Rename field ${index + 1} before saving.`;
    } else if (seen.has(label)) {
      invalidIndices.add(seen.get(label));
      invalidIndices.add(index);
      if (!message) message = `Duplicate field label "${label}". Rename fields ${seen.get(label) + 1} and ${index + 1} before saving.`;
    } else {
      seen.set(label, index);
    }
  });

  return { valid: invalidIndices.size === 0, message, invalidIndices: [...invalidIndices] };
}

const CHOICE_FIELD_TYPES = ["dropdown", "radio", "checkbox"];

// Mirrors backend/utils/formDefinition.js: choice fields need distinct, non-blank options.
// Without them a required dropdown/radio can never be answered by a respondent.
export function validateChoiceFieldOptions(fields) {
  const errors = {};
  if (!Array.isArray(fields)) {
    return { valid: true, message: "", errors, invalidIndices: [] };
  }

  fields.forEach((field, index) => {
    if (!CHOICE_FIELD_TYPES.includes(field?.type)) return;
    const options = Array.isArray(field.options) ? field.options : [];
    const trimmed = options.map((option) => (typeof option === "string" ? option.trim() : ""));
    const label = typeof field.label === "string" ? field.label.trim() : "";
    const name = label ? '"' + label + '"' : "Field " + (index + 1);
    const kind = field.type;

    if (trimmed.some((option) => !option)) {
      errors[index] = name + " has a blank option. Remove it or give it a value before saving.";
    } else if (trimmed.length === 0) {
      errors[index] = field.required && kind !== "checkbox"
        ? "Required " + kind + " " + name + " needs at least one selectable option before it can be saved or published."
        : kind[0].toUpperCase() + kind.slice(1) + " " + name + " needs at least one selectable option.";
    } else if (new Set(trimmed).size !== trimmed.length) {
      errors[index] = name + " has duplicate options. Keep each option unique before saving.";
    }
  });

  const invalidIndices = Object.keys(errors).map(Number);
  return {
    valid: invalidIndices.length === 0,
    message: invalidIndices.length ? errors[invalidIndices[0]] : "",
    errors,
    invalidIndices,
  };
}
