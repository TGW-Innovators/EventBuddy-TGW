const mongoose = require("mongoose");

const MessageSchema = new mongoose.Schema(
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
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
    },
    attachments: [
      {
        url: { type: String, required: true },
        fileType: { type: String, default: "file" },
        fileName: { type: String, default: "" },
        fileSize: { type: Number, default: 0 },
      },
    ],
    reactions: [
      {
        emoji: { type: String, required: true },
        users: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      },
    ],
    isPinned: {
      type: Boolean,
      default: false,
    },
    replyTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Message",
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

MessageSchema.index({ community: 1, channel: 1, createdAt: -1, _id: -1 });
MessageSchema.index({ community: 1, channel: 1, isPinned: 1, createdAt: -1, _id: -1 });

module.exports = mongoose.model("Message", MessageSchema);
