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
    closedAt: {
      type: Date,
      default: null,
    },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

PollSchema.index({ community: 1, channel: 1, createdAt: -1 });

// A single document update evaluates against the latest stored options.
PollSchema.statics.castVote = function (poll, userId, optionId) {
  // Mongoose does not cast aggregation pipeline values.
  const voter = new mongoose.Types.ObjectId(userId.toString());
  const selected = { $literal: optionId };
  return this.findOneAndUpdate(
    {
      _id: poll._id,
      community: poll.community,
      channel: poll.channel,
      isClosed: false,
      archivedAt: null,
      "options.id": optionId,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    },
    [{
      $set: {
        options: {
          $map: {
            input: "$options",
            as: "option",
            in: {
              $mergeObjects: ["$option", {
                votes: {
                  $concatArrays: [
                    { $filter: {
                      input: { $ifNull: ["$option.votes", []] },
                      as: "vote",
                      cond: { $ne: ["$vote", voter] },
                    } },
                    { $cond: [{ $eq: ["$option.id", selected] }, [voter], []] },
                  ],
                },
              }],
            },
          },
        },
      },
    }],
    { new: true, updatePipeline: true }
  );
};

module.exports = mongoose.model("Poll", PollSchema);
