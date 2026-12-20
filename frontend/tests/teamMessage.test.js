import { test } from "node:test";
import assert from "node:assert/strict";
import { sendTeamMessage } from "../src/utils/teamMessage.js";

function mockSocket() {
  const listeners = new Map();
  const socket = {
    connected: true,
    on(event, fn) { listeners.set(event, fn); },
    off(event, fn) { if (listeners.get(event) === fn) listeners.delete(event); },
    timeout() { return this; },
    emit(event, payload, callback) { this.callback = callback; this.event = event; this.payload = payload; },
    listeners,
  };
  socket.volatile = socket;
  return socket;
}

test("disconnected or missing socket rejects without emitting", async () => {
  const socket = mockSocket();
  socket.connected = false;
  await assert.rejects(sendTeamMessage(socket, {}), /Not connected/);
  await assert.rejects(sendTeamMessage(null, {}), /Not connected/);
  assert.equal(socket.callback, undefined);
});

test("success waits for explicit acknowledgement and cleans up", async () => {
  const socket = mockSocket();
  let accepted = false;
  const pending = sendTeamMessage(socket, { body: "hello" }).then(() => { accepted = true; });
  await Promise.resolve();
  assert.equal(accepted, false);
  assert.equal(socket.event, "announcement_push");
  socket.callback(null, { success: true });
  await pending;
  assert.equal(accepted, true);
  assert.equal(socket.listeners.size, 0);
});

test("server rejection and missing acknowledgement payload reject", async () => {
  for (const response of [{ success: false, message: "Forbidden" }, undefined]) {
    const socket = mockSocket();
    const pending = sendTeamMessage(socket, {});
    socket.callback(null, response);
    await assert.rejects(pending, /Forbidden|rejected/);
    assert.equal(socket.listeners.size, 0);
  }
});

test("timeout and disconnect reject; late acknowledgement cannot change outcome", async () => {
  for (const disconnect of [false, true]) {
    const socket = mockSocket();
    const pending = sendTeamMessage(socket, {});
    if (disconnect) socket.listeners.get("disconnect")();
    else socket.callback(new Error("timeout"));
    socket.callback(null, { success: true });
    await assert.rejects(pending, /Connection lost|No server confirmation/);
    assert.equal(socket.listeners.size, 0);
  }
});
