const mongoose = require("mongoose");

// Use a stable address digest so custom recipients need no EventBuddy account.
const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  unsubscribedAt: { type: Date, required: true },
});

module.exports = mongoose.model("EmailOptOut", schema);
