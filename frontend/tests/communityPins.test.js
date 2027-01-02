import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { createPinRefreshTracker, isChannelPinChange } from "../src/utils/communityPins.js";

test("only matching community/channel notifications invalidate the pinned list", () => {
  const event = { communityId: "community-one", channelId: "general", messageId: "old", isPinned: true };
  assert.equal(isChannelPinChange(event, "community-one", "general"), true);
  assert.equal(isChannelPinChange(event, "community-two", "general"), false);
  assert.equal(isChannelPinChange(event, "community-one", "announcements"), false);
  assert.equal(isChannelPinChange(null, "community-one", "general"), false);
});

test("latest refresh wins; a departed channel cannot apply late REST responses", () => {
  const tracker = createPinRefreshTracker();
  const initial = tracker.begin();
  const afterSocketEvent = tracker.begin();
  assert.equal(tracker.accepts(initial), false);
  assert.equal(tracker.accepts(afterSocketEvent), true);
  tracker.cancel();
  assert.equal(tracker.accepts(afterSocketEvent), false);
  const newChannel = createPinRefreshTracker();
  assert.equal(newChannel.accepts(newChannel.begin()), true);
});

test("pinned section shows older messages to members and controls only to moderators", async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const { default: PinnedMessages, MessagePinButton } = await vite.ssrLoadModule("/src/components/community/PinnedMessages.jsx");
  const render = (props) => renderToStaticMarkup(React.createElement(PinnedMessages, {
    messages: [{ _id: "old", sender: { name: "Organizer" }, content: "Important older instructions" }],
    pending: [], ...props,
  }));
  const member = render({ canManagePins: false });
  assert.match(member, /Pinned messages \(1\)/);
  assert.match(member, /Important older instructions/);
  assert.doesNotMatch(member, /Unpin message/);
  assert.match(render({ canManagePins: true }), /Unpin message/);
  assert.match(render({ canManagePins: true, pending: ["old"] }), /disabled=""/);
  assert.match(render({ messages: [] }), /No pinned messages/);
  assert.match(render({ error: "Could not load pinned messages" }), /role="alert".*Retry/);
  const action = renderToStaticMarkup(React.createElement(MessagePinButton, { isPinned: false }));
  assert.match(action, /aria-pressed="false".*Pin message/);
});
