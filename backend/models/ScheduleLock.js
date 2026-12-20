const mongoose = require("mongoose");
// Persistent revision documents serialize transactions sharing any resource.
const schema = new mongoose.Schema({ _id: String, revision: { type: Number, default: 0 } }, { versionKey: false });
module.exports = mongoose.model("ScheduleLock", schema);
