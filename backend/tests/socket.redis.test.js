const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const { io: ioClient } = require("socket.io-client");

const User = require("../models/User");
const Event = require("../models/Event");
const Community = require("../models/Community");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const { initSocket, revokeRegistrationAccess } = require("../socket");

const REDIS_URL = process.env.REDIS_URL;
const JWT_SECRET = "redis-socket-integration-test-secret";
const EVENT_ID = "event-redis-integration";
const mockUsers = {
  "user-organizer": { _id: "user-organizer", role: "organizer", name: "Event Organizer", email: "organizer@example.test", isVerified: true },
  "user-participant": { _id: "user-participant", role: "participant", name: "Registered Participant", email: "participant@example.test", isVerified: true },
};
const mockEvent = { _id: EVENT_ID, organizer: "user-organizer", visibility: "public", status: "published", judges: [] };

const makeQuery = (value) => {
  const promise = Promise.resolve(value);
  promise.select = () => promise;
  promise.populate = () => promise;
  return promise;
};
const createClient = (url, userId) => ioClient(url, {
  transports: ["websocket"],
  reconnection: false,
  auth: { token: jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: "5m" }) },
});
const connectClient = (client) => new Promise((resolve, reject) => {
  client.once("connect", resolve);
  client.once("connect_error", reject);
});
const emitWithAck = (client, event, payload) => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error("Timed out waiting for " + event + " acknowledgement")), 3000);
  client.emit(event, payload, (result) => { clearTimeout(timeout); resolve(result); });
});
const waitForEvent = (client, event) => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error("Timed out waiting for " + event)), 3000);
  client.once(event, (payload) => { clearTimeout(timeout); resolve(payload); });
});
const startSocketInstance = async () => {
  const server = http.createServer();
  const io = initSocket(server);
  await io.redisReady;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, io, url: "http://127.0.0.1:" + server.address().port };
};
const closeSocketInstance = async (instance) => {
  if (!instance) return;
  await new Promise((resolve) => instance.io.close(resolve));
  await Promise.allSettled((instance.io.redisClients || []).map((client) => client.isOpen ? client.quit() : Promise.resolve()));
};

test("Redis adapter broadcasts between instances and revokes remote registration access", { skip: !REDIS_URL, timeout: 15000 }, async () => {
  process.env.JWT_SECRET = JWT_SECRET;
  const originals = {
    userFindById: User.findById,
    eventFindById: Event.findById,
    communityFindOne: Community.findOne,
    registrationFindOne: Registration.findOne,
    submissionFindOne: Submission.findOne,
  };
  User.findById = (id) => makeQuery(mockUsers[id?.toString()] || null);
  Event.findById = () => makeQuery(mockEvent);
  Community.findOne = () => makeQuery(null);
  Registration.findOne = (filter) => {
    const clause = filter?.$or?.find((item) => item.participant);
    return makeQuery(clause?.participant?.toString() === "user-participant" ? {
      _id: "registration-1", event: EVENT_ID, participant: "user-participant", status: "registered",
    } : null);
  };
  Submission.findOne = () => makeQuery(null);

  let firstInstance;
  let secondInstance;
  let participant;
  let organizer;
  try {
    firstInstance = await startSocketInstance();
    secondInstance = await startSocketInstance();
    participant = createClient(firstInstance.url, "user-participant");
    await connectClient(participant);
    const joined = await emitWithAck(participant, "join_event", EVENT_ID);
    assert.equal(joined.success, true);
    assert.ok(joined.audiences.includes("registered"));

    organizer = createClient(secondInstance.url, "user-organizer");
    await connectClient(organizer);
    const initialBroadcast = waitForEvent(participant, "announcement_live");
    organizer.emit("announcement_push", { eventId: EVENT_ID, title: "Cross-instance announcement", visibleTo: "registered" });
    const delivered = await initialBroadcast;
    assert.equal(delivered.title, "Cross-instance announcement");

    const revocationNotice = waitForEvent(participant, "access_revoked");
    await revokeRegistrationAccess(EVENT_ID, "user-participant");
    const revoked = await revocationNotice;
    assert.equal(revoked.eventId, EVENT_ID);
    assert.equal(revoked.reason, "registration_revoked");

    let receivedRegisteredBroadcast = false;
    participant.on("announcement_live", (payload) => {
      if (payload.visibleTo === "registered") receivedRegisteredBroadcast = true;
    });
    organizer.emit("announcement_push", { eventId: EVENT_ID, title: "Must not reach revoked participant", visibleTo: "registered" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(receivedRegisteredBroadcast, false);

    const publicBroadcast = waitForEvent(participant, "announcement_live");
    organizer.emit("announcement_push", { eventId: EVENT_ID, title: "Public event update", visibleTo: "all" });
    const publicDelivery = await publicBroadcast;
    assert.equal(publicDelivery.title, "Public event update");
  } finally {
    participant?.disconnect();
    organizer?.disconnect();
    await Promise.all([closeSocketInstance(firstInstance), closeSocketInstance(secondInstance)]);
    User.findById = originals.userFindById;
    Event.findById = originals.eventFindById;
    Community.findOne = originals.communityFindOne;
    Registration.findOne = originals.registrationFindOne;
    Submission.findOne = originals.submissionFindOne;
  }
});
