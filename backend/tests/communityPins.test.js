const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const express = require("express");
const jwt = require("jsonwebtoken");
const { io: ioClient } = require("socket.io-client");

const User = require("../models/User");
const Community = require("../models/Community");
const Registration = require("../models/Registration");
const Message = require("../models/Message");
const { initSocket } = require("../socket");
const { errorHandler } = require("../utils/errorHandler");

const SECRET = "community-pin-test-only-secret-32chars";
const communityId = "100000000000000000000001";
const otherCommunityId = "100000000000000000000002";
const eventId = "200000000000000000000001";
const oldId = "300000000000000000000001";
const recentId = "300000000000000000000002";
const otherChannelId = "300000000000000000000003";
const foreignId = "300000000000000000000004";
const users = Object.fromEntries(["owner", "moderator", "admin", "member", "outsider", "unverified"].map(id => [
  id, { _id: id, name: id, role: id === "admin" ? "admin" : id === "owner" ? "organizer" : "participant", isVerified: id !== "unverified" },
]));
const community = {
  _id: communityId,
  event: { _id: eventId, organizer: "owner", status: "published", judges: [{ user: "moderator" }] },
  channels: [{ id: "general" }, { id: "announcements", type: "announcement" }],
  members: [{ user: "member", role: "member" }, { user: "outsider", role: "moderator" }],
};
const messages = [
  { _id: oldId, community: communityId, channel: "general", createdAt: new Date("2025-01-01"), content: "Old instruction", isPinned: false },
  { _id: recentId, community: communityId, channel: "general", createdAt: new Date("2026-01-01"), content: "Recent", isPinned: false },
  { _id: otherChannelId, community: communityId, channel: "announcements", createdAt: new Date("2026-01-01"), content: "Other channel", isPinned: true },
  { _id: foreignId, community: otherCommunityId, channel: "general", createdAt: new Date("2026-01-01"), content: "Other community", isPinned: true },
].map(m => ({ ...m, sender: { _id: "owner", name: "Owner" } }));

let server;
let io;
let base;
const clients = [];
const original = [];
function stub(object, name, fn) {
  original.push([object, name, object[name]]);
  object[name] = fn;
}
function query(value) {
  const promise = Promise.resolve(value);
  promise.select = () => promise;
  promise.populate = (path, fields) => {
    if (path === "sender") assert.equal(fields, "name avatar role");
    return promise;
  };
  promise.sort = (sort) => {
    assert.deepEqual(sort, { createdAt: -1, _id: -1 });
    if (Array.isArray(value)) value.sort((a, b) => b.createdAt - a.createdAt || b._id.localeCompare(a._id));
    return promise;
  };
  promise.limit = (n) => query(value.slice(0, n));
  return promise;
}
function matches(message, filter) {
  return Object.entries(filter).every(([key, value]) => message[key] === value);
}
const token = id => jwt.sign({ id }, SECRET);
const endpoint = (channel = "general", comm = communityId) => `${base}/api/community/${comm}/channel/${channel}/messages`;
async function request(id, url, method = "GET", body) {
  const headers = { "Content-Type": "application/json" };
  if (id) headers.Authorization = `Bearer ${token(id)}`;
  const response = await fetch(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
}
const pin = (role, id, value, channel, comm) => request(role, `${endpoint(channel, comm)}/${id}/pin`, "PATCH", { isPinned: value });

before(async () => {
  process.env.JWT_SECRET = SECRET;
  stub(User, "findById", id => query(users[id] || null));
  stub(Community, "findById", id => query(id === communityId ? community : null));
  stub(Registration, "findOne", filter => query(filter.$or.some(clause => clause.participant === "member") ? { status: "registered" } : null));
  stub(Message, "find", filter => query(messages.filter(m => matches(m, filter)).map(m => ({ ...m }))));
  stub(Message, "findOneAndUpdate", async (filter, update, options) => {
    assert.deepEqual(Object.keys(filter).sort(), ["_id", "channel", "community"]);
    assert.deepEqual(Object.keys(update.$set), ["isPinned"]);
    assert.equal(options.new, true);
    const message = messages.find(m => matches(m, filter));
    if (!message) return null;
    Object.assign(message, update.$set);
    return { ...message };
  });

  const app = express();
  app.use(express.json());
  app.use("/api/community", require("../routes/community"));
  app.use(errorHandler);
  server = http.createServer(app);
  io = initSocket(server);
  await io.redisReady;
  server.listen(0);
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  try {
    clients.forEach(client => client.disconnect());
    if (io) {
      await new Promise(resolve => io.close(resolve));
      // Socket.IO does not own the Redis adapter's publisher/subscriber clients.
      // Close both so the test worker can exit when CI sets REDIS_URL.
      const redisClients = io.redisClients || [];
      await Promise.all(redisClients.map(client => client.isOpen ? client.quit() : Promise.resolve()));
      assert.ok(redisClients.every(client => !client.isOpen));
    }
  } finally {
    server?.closeAllConnections();
    for (const [object, name, originalValue] of original) object[name] = originalValue;
  }
});

test("authorized readers see all pins, including old messages outside the latest history page", async () => {
  assert.equal((await pin("owner", oldId, true)).status, 200);
  assert.equal((await pin("owner", recentId, true)).status, 200);
  const pinned = await request("member", `${endpoint()}/pinned`);
  assert.equal(pinned.status, 200);
  assert.equal(pinned.body.canManagePins, false);
  assert.deepEqual(pinned.body.messages.map(m => m._id), [recentId, oldId]);
  const history = await request("member", `${endpoint()}?limit=1`);
  assert.deepEqual(history.body.messages.map(m => m._id), [recentId]);
  assert.equal(history.body.pagination.hasMore, true);
  assert.deepEqual((await request("member", endpoint())).body.messages.map(m => m._id), [oldId, recentId]);
  assert.equal((await request("owner", `${endpoint()}/pinned`)).body.canManagePins, true);
  assert.equal((await request("outsider", `${endpoint()}/pinned`)).status, 403);
  assert.equal((await request(null, `${endpoint()}/pinned`)).status, 401);
});

test("only current organizer, assigned moderator and administrator may set or clear pin state", async () => {
  for (const role of ["member", "outsider", "unverified"]) {
    assert.equal((await pin(role, oldId, false)).status, 403);
  }
  assert.equal((await pin(null, oldId, false)).status, 401);
  assert.equal(messages[0].isPinned, true);
  for (const role of ["moderator", "admin", "owner"]) {
    assert.equal((await request(role, `${endpoint()}/pinned`)).body.canManagePins, true);
    assert.equal((await pin(role, oldId, false)).body.isPinned, false);
    assert.equal((await pin(role, oldId, false)).body.isPinned, false);
    assert.equal((await pin(role, oldId, true)).body.isPinned, true);
  }
  // A former judge cannot rely on a stale community moderator membership.
  community.event.judges = [];
  try {
    assert.equal((await pin("moderator", oldId, false)).status, 403);
  } finally {
    community.event.judges = [{ user: "moderator" }];
  }
  assert.equal(messages[0].createdAt.toISOString(), "2025-01-01T00:00:00.000Z");
});

test("validates boolean, message ID, channel and community scope without modifying other messages", async () => {
  for (const value of ["false", 0, null, undefined, {}]) {
    assert.equal((await pin("owner", oldId, value)).status, 400);
  }
  assert.equal((await pin("owner", "invalid-id", true)).status, 400);
  assert.equal((await pin("owner", oldId, true, "missing")).status, 404);
  assert.equal((await pin("owner", otherChannelId, false)).status, 404);
  assert.equal((await pin("owner", foreignId, false)).status, 404);
  assert.equal((await pin("owner", oldId, false, "general", otherCommunityId)).status, 404);
  assert.equal(messages[2].isPinned, true);
  assert.equal(messages[3].isPinned, true);
});

test("pin and unpin emit only to authorized clients in the specified channel", { timeout: 8000 }, async () => {
  async function connect(id, channel) {
    const client = ioClient(base, { transports: ["websocket"], auth: { token: token(id) }, forceNew: true });
    clients.push(client);
    await once(client, "connect");
    const ack = await client.timeout(1500).emitWithAck("join_channel", { communityId, channelId: channel });
    assert.equal(Boolean(ack.success), id !== "outsider");
    return client;
  }
  const reader = await connect("member", "general");
  const otherChannel = await connect("owner", "announcements");
  const outsider = await connect("outsider", "general");
  const unexpected = [];
  otherChannel.on("message_pin_changed", event => unexpected.push(event));
  outsider.on("message_pin_changed", event => unexpected.push(event));

  for (const isPinned of [false, true]) {
    const delivered = once(reader, "message_pin_changed");
    assert.equal((await pin("owner", oldId, isPinned)).status, 200);
    const [event] = await delivered;
    assert.deepEqual(event, { communityId, channelId: "general", messageId: oldId, isPinned });
  }
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(unexpected, []);
  const unauthorizedEvents = [];
  reader.on("message_pin_changed", event => unauthorizedEvents.push(event));
  assert.equal((await pin("member", oldId, false)).status, 403);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(unauthorizedEvents, []);
});
