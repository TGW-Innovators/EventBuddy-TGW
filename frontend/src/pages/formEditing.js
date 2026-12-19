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
