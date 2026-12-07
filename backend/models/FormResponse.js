const mongoose = require("mongoose");

const formResponseSchema = new mongoose.Schema(
  {
    form: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Form",
      required: [true, "Form reference is required"],
    },
    answers: {
      type: mongoose.Schema.Types.Mixed,
      required: [true, "Answers map is required"],
    },
    submittedAt: {
      type: Date,
      default: Date.now,
    }
  },
  {
    timestamps: true,
  }
);

// Match the organizer pagination/export filter and stable submission order.
formResponseSchema.index({ form: 1, submittedAt: -1, _id: -1 });

module.exports = mongoose.model("FormResponse", formResponseSchema);
