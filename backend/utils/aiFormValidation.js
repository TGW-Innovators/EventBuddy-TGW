const { z } = require("zod");
const { formDefinition } = require("./formDefinition");

const FIELD_TYPES = ["text", "email", "dropdown", "checkbox", "radio", "textarea"];
const CHOICE_TYPES = new Set(["dropdown", "checkbox", "radio"]);
const MAX_FIELDS = 50;
const MAX_OPTIONS = 50;
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_LABEL_LENGTH = 200;
const MAX_TEXT_LENGTH = 200;

const INVALID_AI_FORM_MESSAGE = "AI returned an invalid form structure. Please try again.";

const aiFieldSchema = z
  .object({
    label: z.string().trim().min(1).max(MAX_LABEL_LENGTH),
    type: z.enum(FIELD_TYPES),
    required: z.boolean().default(false),
    placeholder: z.string().trim().max(MAX_TEXT_LENGTH).default(""),
    options: z.array(z.string().trim().min(1).max(MAX_TEXT_LENGTH)).max(MAX_OPTIONS).default([]),
  })
  .transform((field) => ({
    ...field,
    // Only choice fields carry options; repeated choices are collapsed.
    options: CHOICE_TYPES.has(field.type) ? [...new Set(field.options)] : [],
  }))
  .refine((field) => !CHOICE_TYPES.has(field.type) || field.options.length > 0, {
    message: "Choice fields need at least one option.",
  });

// Unknown keys from the model are stripped; only known form properties pass through.
const aiFormStructureSchema = z.object({
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  description: z.string().trim().max(MAX_DESCRIPTION_LENGTH).default(""),
  fields: z.array(aiFieldSchema).min(1).max(MAX_FIELDS),
});

/** Parses model output as JSON, tolerating a surrounding ```json code fence. Returns undefined when invalid. */
function parseAiJson(content) {
  if (typeof content !== "string") return undefined;
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return undefined;
  }
}

/**
 * Validates and normalizes an AI-generated form structure.
 * The result must also satisfy formDefinition, so a generated form can be saved as-is
 * (e.g. no duplicate or reserved labels).
 * @returns {{ success: true, data: object } | { success: false }}
 */
function validateAiFormStructure(content) {
  const parsed = aiFormStructureSchema.safeParse(parseAiJson(content));
  if (!parsed.success) return { success: false };
  if (!formDefinition.safeParse(parsed.data).success) return { success: false };
  return { success: true, data: parsed.data };
}

module.exports = {
  FIELD_TYPES,
  MAX_FIELDS,
  MAX_OPTIONS,
  INVALID_AI_FORM_MESSAGE,
  aiFormStructureSchema,
  parseAiJson,
  validateAiFormStructure,
};
