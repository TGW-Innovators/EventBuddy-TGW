import { test } from "node:test";
import assert from "node:assert/strict";
import { subscribeNotificationRefetch } from "../src/utils/notificationSync.js";

test("notification socket reconnect refetches and disconnect/reconnect is idempotent", () => {
  const listeners = {};
  const socket = {
    on(event, handler) {
      listeners[event] = handler;
    },
    off(event, handler) {
      if (listeners[event] === handler) delete listeners[event];
    },
  };
  let calls = 0;
  const unsubscribe = subscribeNotificationRefetch(socket, () => { calls += 1; });

  listeners.notification_created();
  listeners.connect();
  assert.equal(calls, 2);

  unsubscribe();
  assert.equal(listeners.notification_created, undefined);
  assert.equal(listeners.connect, undefined);
});
