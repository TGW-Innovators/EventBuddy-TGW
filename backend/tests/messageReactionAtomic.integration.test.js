const { test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Message = require("../models/Message");

test("atomic message reactions preserve concurrent users and toggle off clearly", {
    skip: !process.env.MESSAGE_REACTION_TEST_MONGODB_URI,
}, async ()=> {
    const connection = await mongoose
    .createConnection(process.env.MESSAGE_REACTION_TEST_MONGODB_URI)
    .asPromise();

    const Model = connection.model(
        "AtomicMessageReactionTest",
        Message.schema,
        "atomic_message_reaction_test_" + new mongoose.Types.ObjectId()
    );
    try{
        const id = () => new mongoose.Types.ObjectId();
        const community = id();
        const users = Array.from({length : 12},id);

        const message = await Model.create({
            community,
            channel: "general",
            sender: id(),
            content: "Reaction concurrency test",
        });

        await Promise.all(
            users.map((userId) => Model.toggleReaction(message , userId, "🚀"))
        );

            const stored = await Model.findById(message._id);
    const rocket = stored.reactions.find((reaction) => reaction.emoji === "🚀");

    assert.ok(rocket);
    assert.equal(rocket.users.length, users.length);
    assert.deepEqual(
      new Set(rocket.users.map(String)),
      new Set(users.map(String))
    );

    // Toggle one user's reaction off.
    await Model.toggleReaction(stored, users[0], "🚀");

    const afterToggle = await Model.findById(message._id);
    const remaining = afterToggle.reactions.find(
      (reaction) => reaction.emoji === "🚀"
    );

    assert.ok(remaining);
    assert.equal(remaining.users.length, users.length - 1);
    assert.equal(
      remaining.users.some((user) => user.equals(users[0])),
      false
    );

    // A reaction group should disappear when its only user toggles off.

      const singleMessage = await Model.create({
        community,
        channel: "general",
        sender: id(),
        content: "Empty reaction group test",
      });

      await Model.toggleReaction(singleMessage, users[0], "🔥");
      await Model.toggleReaction(singleMessage, users[0], "🔥");

      const singleStored = await Model.findById(singleMessage._id);
      assert.equal(singleStored.reactions.length, 0);

      // Verify duplicate emoji groups are normalized during toggle.
      const duplicateMessage = await Model.create({
        community,
        channel: "general",
        sender: id(),
        content: "Duplicate reaction group test",
        reactions: [
          { emoji: "👍", users: [users[0]] },
          { emoji: "👍", users: [users[1]] },
        ],
      });

      await Model.toggleReaction(duplicateMessage, users[2], "👍");

      const duplicateStored = await Model.findById(duplicateMessage._id);
      const thumbsUpGroups = duplicateStored.reactions.filter(
        (reaction) => reaction.emoji === "👍"
      );

      assert.equal(thumbsUpGroups.length, 1);
      assert.equal(thumbsUpGroups[0].users.length, 3);
    } finally {
      try {
        await Model.collection.drop();
      } finally {
        await connection.close();
      }
    }
  });