import test from "node:test";
import assert from "node:assert/strict";
import { acceptSnapshot, remainingSeconds } from "../src/utils/timerSnapshot.js";

const timer = {
  eventId: "e", roundId: "r", revision: 2,
  deadline: new Date(60000).toISOString(), offsetMs: 15000, pausedAt: 5000,
};

test("late snapshots cannot rewind a round or affect a different timer", () => {
  for (const change of [{ revision: 1 }, { eventId: "other" }, { roundId: "other" }]) {
    assert.equal(acceptSnapshot(timer, { ...timer, ...change }, "e", "r"), timer);
  }
  const next = { ...timer, roundId: "new", revision: 0 };
  assert.equal(acceptSnapshot(timer, next, "e", "new"), next);
});

test("paused snapshots freeze even after the deadline and resume without drift", () => {
  assert.equal(remainingSeconds(timer, 120000), 70);
  const resumed = { ...timer, offsetMs: 130000, pausedAt: null };
  assert.equal(remainingSeconds(resumed, 120000), 70);
  assert.equal(remainingSeconds(resumed, 130000), 60);
  assert.equal(remainingSeconds(resumed, 200000), 0);
});

import { EventEmitter } from "node:events";
import { subscribeTimer } from "../src/utils/timerSnapshot.js";

test("reconnect restores the active timer and cleanup removes subscriptions", () => {
  const socket = new EventEmitter();
  socket.connected = true;
  const ids = { eventId: "e", roundId: "r" };
  const requests = [];
  let snapshot;
  socket.on("timer_subscribe", data => requests.push(data));
  const cleanup = subscribeTimer(socket, "e", "r", update => {
    snapshot = typeof update === "function" ? update(snapshot) : update;
  });
  socket.emit("timer_sync", { ...ids, revision: 1 });
  assert.equal(snapshot.revision, 1);
  socket.emit("disconnect");
  assert.equal(snapshot, null);
  socket.emit("connect");
  assert.deepEqual(requests, [ids, ids]);
  socket.emit("timer_refresh", { eventId: "e" });
  socket.emit("timer_sync", { ...ids, revision: 2 });
  assert.equal(snapshot.revision, 2);
  cleanup();
  socket.emit("connect");
  assert.equal(requests.length, 3);
});
