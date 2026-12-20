const { z } = require("zod");
const { buildAnswerSchema } = require("./formResponseValidation");

const field = z.object({
  label: z.string().trim().min(1),
  type: z.string(),
  required: z.boolean().default(false),
  placeholder: z.string().trim().default(""),
  options: z.array(z.string().trim().min(1)).default([]),
}).superRefine(({ type, options, label }, ctx) => {
  if (["radio", "checkbox", "dropdown"].includes(type) &&
      (!options.length || new Set(options).size !== options.length)) {
    ctx.addIssue({ code: "custom", message: `Provide distinct choices for "${label}".` });
  }
});

const formDefinition = z.object({
  title: z.string().trim().min(1, "Form title is required."),
  description: z.string().trim().optional(),
  formType: z.enum(["registration", "mentor", "feedback", "custom"]).optional(),
  targetAudience: z.enum(["participants", "mentors", "judges", "public"]).optional(),
  fields: z.array(field).superRefine((fields, ctx) => {
    const result = buildAnswerSchema(fields);
    if (!result.success) ctx.addIssue({ code: "custom", message: result.message });
  }),
  isPublished: z.boolean().optional(),
}).strict();

module.exports = { formDefinition };
