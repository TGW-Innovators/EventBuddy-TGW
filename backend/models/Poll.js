const mongoose = require("mongoose");

const PollOptionSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
  },
  text: {
    type: String,
    required: true,
    trim: true,
    maxlength: [100, "Poll option cannot exceed 100 characters"],
  },
  votes: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  ],
});

const PollSchema = new mongoose.Schema(
  {
    community: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Community",
      required: true,
    },
    channel: {
      type: String,
      required: true,
      default: "general",
    },
    creator: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    question: {
      type: String,
      required: true,
      trim: true,
      maxlength: [300, "Poll question cannot exceed 300 characters"],
    },
    options: [PollOptionSchema],
    expiresAt: {
      type: Date,
      default: null,
    },
    isClosed: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

PollSchema.index({ community: 1, channel: 1, createdAt: -1 });

module.exports = mongoose.model("Poll", PollSchema);
