const mongoose = require("mongoose");

const eventAuditSchema = new mongoose.Schema(
  {
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
      required: true,
      immutable: true,
    },
    action: {
      type: String,
      required: true,
      immutable: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      immutable: true,
    },
    changes: {
      type: [
        {
          field: { type: String, required: true },
          before: { type: mongoose.Schema.Types.Mixed, default: null },
          after: { type: mongoose.Schema.Types.Mixed, default: null },
        },
      ],
      default: [],
      immutable: true,
    },
  },
  {
    timestamps: false,
    versionKey: false,
  }
);

eventAuditSchema.index({ event: 1, timestamp: -1, _id: -1 });

eventAuditSchema.pre("save", function (next) {
  if (!this.isNew) {
    return next(new Error("Event audit entries are append-only."));
  }
  next();
});

for (const operation of [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
]) {
  eventAuditSchema.pre(operation, function (next) {
    next(new Error("Event audit entries are append-only."));
  });
}

module.exports = mongoose.model("EventAudit", eventAuditSchema);
