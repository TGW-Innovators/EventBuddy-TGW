const mongoose = require("mongoose");

const CHOICE_FIELD_TYPES = ["dropdown", "radio", "checkbox"];

const formFieldSchema = new mongoose.Schema({
  label: {
    type: String,
    required: [true, "Field label is required"],
    trim: true,
  },
  type: {
    type: String,
    enum: ["text", "email", "dropdown", "checkbox", "radio", "textarea"],
    required: [true, "Field type is required"],
  },
  options: {
    type: [String],
    default: [],
    validate: {
      // Mirror backend/utils/formDefinition.js at the model boundary so required
      // dropdown/radio fields can never be stored without a selectable option.
      validator: function (options) {
        if (!CHOICE_FIELD_TYPES.includes(this.type)) return true;
        if (!Array.isArray(options) || options.length === 0) return false;
        const trimmed = options.map((option) => (typeof option === "string" ? option.trim() : ""));
        return trimmed.every(Boolean) && new Set(trimmed).size === trimmed.length;
      },
      message: 'Choice fields need at least one distinct, non-blank option.',
    },
  },
  required: {
    type: Boolean,
    default: false,
  },
  placeholder: {
    type: String,
    default: "",
    trim: true,
  }
});

const formSchema = new mongoose.Schema(
  {
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
      required: [true, "Event reference is required"],
    },
    title: {
      type: String,
      required: [true, "Form title is required"],
      trim: true,
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    formType: {
      type: String,
      enum: ["registration", "mentor", "feedback", "custom"],
      default: "custom",
    },
    targetAudience: {
      type: String,
      enum: ["participants", "mentors", "judges", "public"],
      default: "public",
    },
    fields: [formFieldSchema],
    archivedAt: { type: Date, default: null },
    fieldsLocked: { type: Boolean, default: false },
    isPublished: {
      type: Boolean,
      default: false,
    }
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("Form", formSchema);
