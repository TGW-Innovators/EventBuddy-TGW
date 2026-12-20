const mongoose = require("mongoose");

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
