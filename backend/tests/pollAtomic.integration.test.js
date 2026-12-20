const { test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Poll = require("../models/Poll");

// Use a disposable collection in a dedicated test database, never production.
test("atomic poll votes preserve concurrent voters and single-choice changes", {
  skip: !process.env.POLL_TEST_MONGODB_URI,
}, async () => {
  const connection = await mongoose.createConnection(process.env.POLL_TEST_MONGODB_URI).asPromise();
  const Model = connection.model("AtomicPollTest", Poll.schema, "atomic_poll_test_" + new mongoose.Types.ObjectId());
  try {
    const id = () => new mongoose.Types.ObjectId();
    const voters = Array.from({ length: 12 }, id);
    const poll = await Model.create({
      community: id(), channel: "general", creator: id(), question: "Choose",
      options: [{ id: "a", text: "A" }, { id: "b", text: "B" }],
    });
    await Promise.all(voters.flatMap(v => [
      Model.castVote(poll, v, "a"), Model.castVote(poll, v, "b"),
      Model.castVote(poll, v, "a"),
    ]));
    const stored = await Model.findById(poll._id);
    const votes = stored.options.flatMap(o => o.votes.map(String));
    assert.equal(votes.length, voters.length);
    assert.deepEqual(new Set(votes), new Set(voters.map(String)));
    const updated = await Model.castVote(poll, voters[0], "b");
    assert.equal(updated.options[1].votes.filter(v => v.equals(voters[0])).length, 1);
    assert.equal(updated.options[0].votes.some(v => v.equals(voters[0])), false);
    assert.equal(await Model.castVote(poll, voters[0], "invalid"), null);
    await Model.updateOne({ _id: poll._id }, { isClosed: true });
    assert.equal(await Model.castVote(poll, voters[0], "a"), null);
  } finally {
    try { await Model.collection.drop(); } finally { await connection.close(); }
  }
});
