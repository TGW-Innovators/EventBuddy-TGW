const { z } = require("zod");

const SUPPORTED_FIELD_TYPES = new Set([
  "text",
  "email",
  "dropdown",
  "checkbox",
  "radio",
  "textarea",
]);

function buildAnswerSchema(fields) {
  if (!Array.isArray(fields) || fields.length === 0) {
    return {
      success: false,
      message: "This form does not contain any fields to validate.",
    };
  }

  const shape = Object.create(null);
  const labels = new Set();

  for (const field of fields) {
    const label = typeof field?.label === "string" ? field.label : "";

    if (!label.trim()) {
      return {
        success: false,
        message: "This form contains a field without a valid label.",
      };
    }

    if (Object.prototype.hasOwnProperty.call(Object.prototype, label)) {
      return {
        success: false,
        message: "This form contains a reserved field label and cannot accept responses.",
      };
    }

    if (labels.has(label)) {
      return {
        success: false,
        message: "This form contains duplicate field labels: '" + label + "'.",
      };
    }

    labels.add(label);

    if (!SUPPORTED_FIELD_TYPES.has(field.type)) {
      return {
        success: false,
        message: "Field '" + label + "' has an unsupported field type.",
      };
    }

    const required = field.required === true;
    const requiredMessage = "Field '" + label + "' is required.";
    let valueSchema;

    switch (field.type) {
      case "text":
      case "textarea":
        valueSchema = z
          .string({ required_error: requiredMessage })
          .superRefine((value, context) => {
            if (required && value.trim().length === 0) {
              context.addIssue({
                code: z.ZodIssueCode.custom,
                message: requiredMessage,
              });
            }
          });
        break;

      case "email": {
        const emailMessage = "Field '" + label + "' must be a valid email address.";
        const normalizedInput = (value) =>
          typeof value === "string" ? value.trim() : value;

        if (required) {
          valueSchema = z.preprocess(
            normalizedInput,
            z
              .string({ required_error: requiredMessage })
              .min(1, requiredMessage)
              .email(emailMessage)
          );
        } else {
          valueSchema = z.preprocess(
            normalizedInput,
            z.union([z.literal(""), z.string().email(emailMessage)])
          );
        }
        break;
      }

      case "dropdown":
      case "radio": {
        const configuredOptions = new Set(
          Array.isArray(field.options)
            ? field.options.filter(
                (option) => typeof option === "string" && option.trim().length > 0
              )
            : []
        );
        const optionMessage =
          "Field '" + label + "' must match one of its configured options.";
        const optionSchema = z
          .string()
          .refine((value) => configuredOptions.has(value), optionMessage);

        valueSchema = required
          ? z
              .string({ required_error: requiredMessage })
              .min(1, requiredMessage)
              .refine((value) => configuredOptions.has(value), optionMessage)
          : z.union([z.literal(""), optionSchema]);
        break;
      }

      case "checkbox": {
        const configuredOptions = new Set(
          Array.isArray(field.options)
            ? field.options.filter(
                (option) => typeof option === "string" && option.trim().length > 0
              )
            : []
        );
        const optionMessage =
          "Field '" + label + "' contains an option that is not configured.";

        const checkboxArraySchema = required
          ? z
              .array(z.string().refine((value) => configuredOptions.has(value), optionMessage))
              .min(1, requiredMessage)
          : z.array(z.string().refine((value) => configuredOptions.has(value), optionMessage));

        valueSchema = checkboxArraySchema.superRefine((values, context) => {
          if (new Set(values).size !== values.length) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: "Field '" + label + "' cannot contain duplicate options.",
            });
          }
        });
        break;
      }

      default:
        return {
          success: false,
          message: "Field '" + label + "' has an unsupported field type.",
        };
    }

    Object.defineProperty(shape, label, {
      value: required ? valueSchema : valueSchema.optional(),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return {
    success: true,
    schema: z.object(shape).strict(),
    labels,
  };
}

function validateFormAnswers(fields, answers) {
  if (
    answers === null ||
    typeof answers !== "object" ||
    Array.isArray(answers) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(answers))
  ) {
    return {
      success: false,
      message: "Response answers must be a valid key-value object.",
    };
  }

  const schemaResult = buildAnswerSchema(fields);
  if (!schemaResult.success) {
    return schemaResult;
  }

  const unexpectedKeys = Object.keys(answers).filter(
    (key) => !schemaResult.labels.has(key)
  );

  if (unexpectedKeys.length > 0) {
    return {
      success: false,
      message: "Unexpected answer field(s): " + unexpectedKeys.join(", ") + ".",
    };
  }

  const result = schemaResult.schema.safeParse(answers);
  if (!result.success) {
    return {
      success: false,
      message:
        result.error.issues[0]?.message ||
        "Response answers do not match the configured form fields.",
    };
  }

  return {
    success: true,
    data: result.data,
  };
}

module.exports = {
  validateFormAnswers,
  buildAnswerSchema,
};
