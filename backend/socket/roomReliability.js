const { randomUUID } = require("crypto");

// Redis server time avoids clock skew between application workers.
const WINDOW_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now-window)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
  local first = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1, tonumber(first[2])+window-now)
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return 0
`;

const PRESENCE_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if ARGV[1] ~= '' then
  redis.call('ZADD', KEYS[1], now+tonumber(ARGV[2]), ARGV[1])
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return redis.call('ZCARD', KEYS[1])
`;

function createRoomReliability(redis) {
  const key = (kind, id) => "eventbuddy:reliability:" + kind + ":" + encodeURIComponent(id);
  return {
    async limit(userId, limit = 30, windowMs = 60000) {
      const retryAfterMs = Number(await redis.eval(WINDOW_SCRIPT, {
        keys: [key("rate", userId)],
        arguments: [String(windowMs), String(limit), randomUUID()],
      }));
      return retryAfterMs ? { success: false, code: "RATE_LIMITED", retryAfterMs } : { success: true };
    },
    async presence(room, socketId = "", ttlMs = 90000) {
      return Number(await redis.eval(PRESENCE_SCRIPT, {
        keys: [key("presence", room)],
        arguments: [socketId, String(ttlMs)],
      }));
    },
    async append(room, event, payload) {
      return redis.xAdd(key("replay", room), "*", {
        event, payload: JSON.stringify(payload),
      }, { TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: 1000 } });
    },
    async replay(room, cursor) {
      if (typeof cursor !== "string" || !/^\d{1,20}-\d{1,20}$/.test(cursor)) {
        throw new Error("Invalid replay cursor");
      }
      const stream = key("replay", room);
      const first = await redis.xRange(stream, "-", "+", { COUNT: 1 });
      const compare = (a, b) => {
        const [am, as] = a.split("-").map(BigInt);
        const [bm, bs] = b.split("-").map(BigInt);
        return am === bm ? (as < bs ? -1 : as > bs ? 1 : 0) : am < bm ? -1 : 1;
      };
      if (cursor !== "0-0" && (!first.length || compare(cursor, first[0].id) < 0)) {
        return { resetRequired: true, events: [] };
      }
      const rows = await redis.xRange(stream, "(" + cursor, "+", { COUNT: 101 });
      return {
        resetRequired: false,
        hasMore: rows.length > 100,
        events: rows.slice(0, 100).map(row => ({
          cursor: row.id, event: row.message.event, payload: JSON.parse(row.message.payload),
        })),
      };
    },
    async leave(room, socketId) {
      await redis.zRem(key("presence", room), socketId);
    },
  };
}

module.exports = { createRoomReliability };
