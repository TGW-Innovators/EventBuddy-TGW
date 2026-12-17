/**
 * Sliding-window per-user rate limiter for Socket.IO events.
 */
class SocketSlidingWindowRateLimiter {
  constructor(options = {}) {
    this.windowMs =
      Number.isInteger(options.windowMs) && options.windowMs > 0
        ? options.windowMs
        : 10_000;
    this.maxEvents =
      Number.isInteger(options.maxEvents) && options.maxEvents > 0
        ? options.maxEvents
        : 20;
    this.nowFn = options.nowFn || (() => Date.now());
    this.buckets = new Map();
  }

  consume(key) {
    const now = this.nowFn();
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key) || [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxEvents) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? now;
      return {
        allowed: false,
        code: "RATE_LIMITED",
        remaining: 0,
        retryAfterMs: Math.max(1, oldest + this.windowMs - now),
      };
    }

    active.push(now);
    this.buckets.set(key, active);
    return {
      allowed: true,
      code: null,
      remaining: Math.max(0, this.maxEvents - active.length),
      retryAfterMs: 0,
    };
  }

  clear(key) {
    if (key) this.buckets.delete(key);
    else this.buckets.clear();
  }
}

/**
 * Distributed room presence tracker backed by Redis sorted sets when a Redis
 * client is available, falling back to an in-memory TTL store otherwise.
 */
class PresenceTracker {
  constructor(options = {}) {
    this.redisClient = options.redisClient || null;
    this.ttlMs =
      Number.isInteger(options.ttlMs) && options.ttlMs > 0
        ? options.ttlMs
        : 60_000;
    this.nowFn = options.nowFn || (() => Date.now());
    this.prefix = options.prefix || "eventbuddy:presence:";
    this.memoryRooms = new Map();
  }

  setRedisClient(client) {
    this.redisClient = client || null;
  }

  roomKey(roomName) {
    return `${this.prefix}${roomName}`;
  }

  async markPresent(roomName, memberId) {
    if (!roomName || !memberId) return 0;
    const now = this.nowFn();
    const expiresAt = now + this.ttlMs;
    const id = String(memberId);

    if (this.redisClient && this.redisClient.isOpen) {
      const key = this.roomKey(roomName);
      await this.redisClient.zAdd(key, { score: expiresAt, value: id });
      await this.redisClient.zRemRangeByScore(key, 0, now);
      await this.redisClient.pExpire(key, this.ttlMs);
      return this.redisClient.zCard(key);
    }

    let members = this.memoryRooms.get(roomName);
    if (!members) {
      members = new Map();
      this.memoryRooms.set(roomName, members);
    }
    members.set(id, expiresAt);
    this._pruneMemoryRoom(roomName, now);
    return members.size;
  }

  async removePresent(roomName, memberId) {
    if (!roomName || !memberId) return 0;
    const now = this.nowFn();
    const id = String(memberId);

    if (this.redisClient && this.redisClient.isOpen) {
      const key = this.roomKey(roomName);
      await this.redisClient.zRem(key, id);
      await this.redisClient.zRemRangeByScore(key, 0, now);
      return this.redisClient.zCard(key);
    }

    const members = this.memoryRooms.get(roomName);
    if (!members) return 0;
    members.delete(id);
    this._pruneMemoryRoom(roomName, now);
    return members.size;
  }

  async getActiveCount(roomName) {
    if (!roomName) return 0;
    const now = this.nowFn();

    if (this.redisClient && this.redisClient.isOpen) {
      const key = this.roomKey(roomName);
      await this.redisClient.zRemRangeByScore(key, 0, now);
      return this.redisClient.zCard(key);
    }

    this._pruneMemoryRoom(roomName, now);
    return this.memoryRooms.get(roomName)?.size || 0;
  }

  async getActiveMembers(roomName) {
    if (!roomName) return [];
    const now = this.nowFn();

    if (this.redisClient && this.redisClient.isOpen) {
      const key = this.roomKey(roomName);
      await this.redisClient.zRemRangeByScore(key, 0, now);
      return this.redisClient.zRange(key, 0, -1);
    }

    this._pruneMemoryRoom(roomName, now);
    return Array.from(this.memoryRooms.get(roomName)?.keys() || []);
  }

  _pruneMemoryRoom(roomName, now) {
    const members = this.memoryRooms.get(roomName);
    if (!members) return;
    for (const [id, exp] of members.entries()) {
      if (exp <= now) {
        members.delete(id);
      }
    }
    if (members.size === 0) {
      this.memoryRooms.delete(roomName);
    }
  }
}

/**
 * Fetches deduplicated missed messages since a cursor timestamp/message ID for
 * ack-based reconnect replay.
 */
async function fetchMissedMessages({
  MessageModel,
  communityId,
  channelId,
  sinceTimestamp,
  sinceId,
  limit = 50,
}) {
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const query = {
    community: communityId,
    channel: channelId,
  };

  if (sinceTimestamp) {
    const sinceDate = new Date(sinceTimestamp);
    if (!Number.isNaN(sinceDate.getTime())) {
      query.createdAt = { $gte: sinceDate };
    }
  }

  const rawMessages = await MessageModel.find(query)
    .sort({ createdAt: 1, _id: 1 })
    .limit(safeLimit + 1)
    .lean();

  const seen = new Set();
  const filtered = [];
  let passedSinceId = !sinceId;

  for (const msg of rawMessages) {
    const id = msg?._id?.toString();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    if (!passedSinceId) {
      if (id === String(sinceId)) {
        passedSinceId = true;
      }
      continue;
    }

    filtered.push(msg);
    if (filtered.length >= safeLimit) break;
  }

  const last = filtered[filtered.length - 1] || null;
  return {
    messages: filtered,
    nextCursor: last
      ? {
          sinceId: last._id.toString(),
          sinceTimestamp: last.createdAt
            ? new Date(last.createdAt).toISOString()
            : null,
        }
      : null,
  };
}

module.exports = {
  SocketSlidingWindowRateLimiter,
  PresenceTracker,
  fetchMissedMessages,
};
