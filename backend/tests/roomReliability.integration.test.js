const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createClient } = require("@redis/client");
const { createRoomReliability } = require("../socket/roomReliability");

test("independent Redis clients share rate limits, presence and replay", {
  skip: !process.env.REDIS_URL && process.env.CI !== "true", timeout: 15000,
}, async () => {
  if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required in CI; refusing to skip Redis integration coverage.");
  const first = createClient({ url: process.env.REDIS_URL });
  const second = createClient({ url: process.env.REDIS_URL });
  const id = randomUUID();
  try {
    await Promise.all([first.connect(), second.connect()]);
    const a = createRoomReliability(first);
    const b = createRoomReliability(second);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      (i % 2 ? a : b).limit(id, 3, 60000)));
    assert.equal(results.filter(result => result.success).length, 3);
    assert.ok(results.filter(result => !result.success).every(result =>
      result.code === "RATE_LIMITED" && result.retryAfterMs > 0));
    await a.presence(id, "first", 100);
    await b.presence(id, "second", 5000);
    assert.equal(await a.presence(id), 2);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(await b.presence(id), 1);
    await b.leave(id, "second");
    assert.equal(await a.presence(id), 0);
    const cursor = await a.append(id, "chat_message", { _id: "first" });
    const next = await b.append(id, "chat_message", { _id: "second" });
    const replay = await a.replay(id, cursor);
    assert.equal(replay.resetRequired, false);
    assert.deepEqual(replay.events, [{ cursor: next, event: "chat_message", payload: { _id: "second" } }]);
    assert.equal((await b.replay(id, "1-0")).resetRequired, true);
    assert.deepEqual((await b.replay(id, next)).events, []);
  } finally {
    if (first.isOpen) {
      await first.del(["rate", "presence", "replay"].map(kind =>
        "eventbuddy:reliability:" + kind + ":" + encodeURIComponent(id)));
    }
    await Promise.allSettled([first, second].map(client => client.isOpen ? client.quit() : Promise.resolve()));
  }
});
