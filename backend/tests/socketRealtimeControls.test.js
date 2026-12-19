const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  SocketSlidingWindowRateLimiter,
  PresenceTracker,
  fetchMissedMessages,
} = require("../utils/socketRealtimeControls");

describe("SocketRealtimeControls (presence, replay, rate limiting)", () => {
  test("enforces sliding-window rate limits with RATE_LIMITED code and recovers after window", () => {
    let now = 10_000;
    const limiter = new SocketSlidingWindowRateLimiter({
      windowMs: 1000,
      maxEvents: 2,
      nowFn: () => now,
    });

    assert.equal(limiter.consume("user1:typing").allowed, true);
    assert.equal(limiter.consume("user1:typing").allowed, true);

    const blocked = limiter.consume("user1:typing");
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.code, "RATE_LIMITED");
    assert.ok(blocked.retryAfterMs > 0);

    // Different user has independent quota
    assert.equal(limiter.consume("user2:typing").allowed, true);

    now += 1100;
    assert.equal(limiter.consume("user1:typing").allowed, true);
  });

  test("tracks room presence with TTL expiry and explicit leave cleanup", async () => {
    let now = 1000;
    const tracker = new PresenceTracker({
      ttlMs: 5000,
      nowFn: () => now,
    });

    assert.equal(await tracker.markPresent("channel_1_general", "u1"), 1);
    assert.equal(await tracker.markPresent("channel_1_general", "u2"), 2);
    assert.equal(await tracker.getActiveCount("channel_1_general"), 2);

    // Advance past u1 TTL while refreshing u2
    now += 3000;
    await tracker.markPresent("channel_1_general", "u2");
    now += 3000;
    assert.equal(await tracker.getActiveCount("channel_1_general"), 1);
    assert.deepEqual(await tracker.getActiveMembers("channel_1_general"), ["u2"]);

    assert.equal(await tracker.removePresent("channel_1_general", "u2"), 0);
  });

  test("uses Redis sorted sets when an open Redis client is attached", async () => {
    const zsets = new Map();
    const fakeRedis = {
      isOpen: true,
      async zAdd(key, { score, value }) {
        if (!zsets.has(key)) zsets.set(key, new Map());
        zsets.get(key).set(value, score);
      },
      async zRemRangeByScore(key, min, max) {
        const set = zsets.get(key);
        if (!set) return;
        for (const [k, s] of set.entries()) {
          if (s >= min && s <= max) set.delete(k);
        }
      },
      async zRem(key, value) {
        zsets.get(key)?.delete(value);
      },
      async pExpire() {},
      async zCard(key) {
        return zsets.get(key)?.size || 0;
      },
      async zRange(key) {
        return Array.from(zsets.get(key)?.keys() || []);
      },
    };

    const tracker = new PresenceTracker({
      redisClient: fakeRedis,
      ttlMs: 5000,
      nowFn: () => 1000,
    });

    assert.equal(await tracker.markPresent("event_1", "user:1"), 1);
    assert.deepEqual(await tracker.getActiveMembers("event_1"), ["user:1"]);
    assert.equal(await tracker.removePresent("event_1", "user:1"), 0);
  });

  test("replays missed messages after acknowledged cursor without duplicates", async () => {
    const docs = [
      { _id: "m1", content: "first", createdAt: new Date("2026-12-17T00:00:00.000Z") },
      { _id: "m2", content: "second", createdAt: new Date("2026-12-17T00:00:01.000Z") },
      { _id: "m2", content: "second-dup", createdAt: new Date("2026-12-17T00:00:01.000Z") },
      { _id: "m3", content: "third", createdAt: new Date("2026-12-17T00:00:02.000Z") },
    ];

    const fakeMessageModel = {
      find() {
        return {
          sort() {
            return this;
          },
          limit() {
            return this;
          },
          lean() {
            return Promise.resolve(docs);
          },
        };
      },
    };

    const replay = await fetchMissedMessages({
      MessageModel: fakeMessageModel,
      communityId: "comm-1",
      channelId: "general",
      sinceTimestamp: "2026-12-17T00:00:00.000Z",
      sinceId: "m1",
      limit: 10,
    });

    assert.deepEqual(
      replay.messages.map((m) => m._id),
      ["m2", "m3"]
    );
    assert.equal(replay.nextCursor.sinceId, "m3");
  });
});
