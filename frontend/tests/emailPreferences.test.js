import assert from "node:assert/strict";
import { test } from "node:test";
import { unsubscribe } from "../src/services/emailPreferences.js";

test("unsubscribe confirms explicitly using the token and handles expected states", async (t) => {
  const replies = [
    new Response('{"status":"unsubscribed"}', { status: 200 }),
    new Response('{"status":"already_unsubscribed"}', { status: 200 }),
    new Response(null, { status: 400 }),
    new Response(null, { status: 410 }),
    new Response(null, { status: 500 }),
  ];
  const request = t.mock.method(globalThis, "fetch", async () => replies.shift());
  assert.equal(await unsubscribe(null), "invalid");
  assert.equal(request.mock.callCount(), 0);
  for (const status of ["unsubscribed", "already_unsubscribed", "invalid", "expired"]) {
    assert.equal(await unsubscribe("fixture-token"), status);
  }
  assert.deepEqual(request.mock.calls[0].arguments, ["/api/email-preferences/unsubscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    referrerPolicy: "no-referrer",
    body: '{"token":"fixture-token"}',
  }]);
  await assert.rejects(unsubscribe("fixture-token"), /request failed/i);
});
