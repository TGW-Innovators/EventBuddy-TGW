import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CHAT_PAGE_SIZE,
  mergeInitialMessages,
  mergeLiveMessage,
  shouldApplySubmittedMessage,
  applySubmittedMessage,
  prependOlderMessages,
  mergeMessageReaction,
  isNearBottom,
} from "../src/utils/communityMessages.js";

describe("Community chat message state utilities (#112)", () => {
  test("exports default chat page size of 50", () => {
    assert.equal(DEFAULT_CHAT_PAGE_SIZE, 50);
  });

  test("mergeLiveMessage deduplicates REST and Socket.IO deliveries with the same _id", () => {
    const initial = [
      { _id: "m1", content: "Hello" },
      { _id: "m2", content: "World" },
    ];

    const afterRest = mergeLiveMessage(initial, { _id: "m3", content: "New msg" });
    assert.deepEqual(
      afterRest.map((m) => m._id),
      ["m1", "m2", "m3"]
    );

    // Same message arriving again via Socket.IO "chat_message" must not duplicate
    const afterSocket = mergeLiveMessage(afterRest, { _id: "m3", content: "New msg" });
    assert.equal(afterSocket.length, 3);
    assert.strictEqual(afterSocket, afterRest);
  });

  test("mergeInitialMessages preserves in-flight live socket messages without duplicating fetched ones", () => {
    const inFlight = [
      { _id: "m50", content: "Already in fetch" },
      { _id: "m51", content: "Arrived via socket during fetch" },
    ];
    const fetched = [
      { _id: "m49", content: "Older" },
      { _id: "m50", content: "Already in fetch" },
    ];

    const merged = mergeInitialMessages(inFlight, fetched);
    assert.deepEqual(
      merged.map((m) => m._id),
      ["m49", "m50", "m51"]
    );
  });

  test("prependOlderMessages places older history first and eliminates boundary duplicates", () => {
    const current = [
      { _id: "m51", content: "Fifty-one" },
      { _id: "m52", content: "Fifty-two" },
    ];
    const olderPage = [
      { _id: "m49", content: "Forty-nine" },
      { _id: "m50", content: "Fifty" },
      { _id: "m51", content: "Fifty-one" },
    ];

    const combined = prependOlderMessages(current, olderPage);
    assert.deepEqual(
      combined.map((m) => m._id),
      ["m49", "m50", "m51", "m52"]
    );
  });

  test("mergeMessageReaction updates only the target message reactions", () => {
    const messages = [
      { _id: "m1", content: "One", reactions: [] },
      { _id: "m2", content: "Two", reactions: [] },
    ];
    const updatedReactions = [{ emoji: "🚀", users: ["u1"] }];

    const next = mergeMessageReaction(messages, "m2", updatedReactions);
    assert.deepEqual(next[0].reactions, []);
    assert.deepEqual(next[1].reactions, updatedReactions);
  });

  test("isNearBottom detects when user is scrolled up reading older history", () => {
    assert.equal(
      isNearBottom({ scrollHeight: 1000, scrollTop: 550, clientHeight: 400 }),
      true
    );
    assert.equal(
      isNearBottom({ scrollHeight: 1000, scrollTop: 100, clientHeight: 400 }),
      false
    );
  });

  test("applySubmittedMessage ignores stale responses after channel switch and appends matching ones", () => {
    const channelBMessages = [{ _id: "b1", channel: "announcements", content: "Existing B" }];
    const staleFromChannelA = {
      _id: "a1",
      community: "comm-1",
      channel: "general",
      content: "Sent before switching",
    };

    // Switched channel while POST was in flight (requestId changed from 1 -> 2)
    assert.equal(
      shouldApplySubmittedMessage({
        submittedMessage: staleFromChannelA,
        requestId: 1,
        currentRequestId: 2,
        targetCommunityId: "comm-1",
        targetChannelId: "general",
      }),
      false
    );

    const afterStale = applySubmittedMessage(channelBMessages, {
      submittedMessage: staleFromChannelA,
      requestId: 1,
      currentRequestId: 2,
      targetCommunityId: "comm-1",
      targetChannelId: "general",
    });
    assert.strictEqual(afterStale, channelBMessages);
    assert.equal(afterStale.length, 1);

    // Same channel and matching requestId applies and deduplicates cleanly
    const sameChannelMessages = [{ _id: "a0", channel: "general", content: "First" }];
    const afterValid = applySubmittedMessage(sameChannelMessages, {
      submittedMessage: staleFromChannelA,
      requestId: 1,
      currentRequestId: 1,
      targetCommunityId: "comm-1",
      targetChannelId: "general",
    });
    assert.deepEqual(
      afterValid.map((m) => m._id),
      ["a0", "a1"]
    );

    const afterDuplicate = applySubmittedMessage(afterValid, {
      submittedMessage: staleFromChannelA,
      requestId: 1,
      currentRequestId: 1,
      targetCommunityId: "comm-1",
      targetChannelId: "general",
    });
    assert.strictEqual(afterDuplicate, afterValid);
  });
});
