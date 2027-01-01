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
      required: function () {
        return !this.deletedAt;
      },
      trim: true,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    deletedByRole: {
      type: String,
      enum: ["member", "moderator", "organizer", "admin", null],
      default: null,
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

module.exports = mongoose.model("Message", MessageSchema);
