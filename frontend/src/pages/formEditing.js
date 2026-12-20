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
