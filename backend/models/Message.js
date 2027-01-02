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

MessageSchema.statics.toggleReaction = function (message, userId, emoji) {
  const voter = new mongoose.Types.ObjectId(userId.toString());
  const selected = { $literal: emoji };

  return this.findOneAndUpdate(
    {
      _id: message._id,
      community: message.community,
      channel: message.channel,
    },
    [
      {
        $set: {
          reactions: {
            $let: {
              vars: {
                matching: {
                  $filter: {
                    input: { $ifNull: ["$reactions", []] },
                    as: "reaction",
                    cond: { $eq: ["$$reaction.emoji", selected] },
                  },
                },
                others: {
                  $filter: {
                    input: { $ifNull: ["$reactions", []] },
                    as: "reaction",
                    cond: { $ne: ["$$reaction.emoji", selected] },
                  },
                },
              },
              in: {
                $let: {
                  vars: {
                    existingUsers: {
                      $reduce: {
                        input: "$$matching",
                        initialValue: [],
                        in: {
                          $setUnion: [
                            "$$value",
                            { $ifNull: ["$$this.users", []] },
                          ],
                        },
                      },
                    },
                  },
                  in: {
                    $let: {
                      vars: {
                        nextUsers: {
                          $cond: [
                            { $in: [voter, "$$existingUsers"] },
                            {
                              $filter: {
                                input: "$$existingUsers",
                                as: "user",
                                cond: { $ne: ["$$user", voter] },
                              },
                            },
                            { $concatArrays: ["$$existingUsers", [voter]] },
                          ],
                        },
                      },
                      in: {
                        $cond: [
                          { $gt: [{ $size: "$$nextUsers" }, 0] },
                          {
                            $concatArrays: [
                              "$$others",
                              [{ emoji: selected, users: "$$nextUsers" }],
                            ],
                          },
                          "$$others",
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    ],
    { returnDocument: "after", updatePipeline: true }
  );
};

module.exports = mongoose.model("Message", MessageSchema);
