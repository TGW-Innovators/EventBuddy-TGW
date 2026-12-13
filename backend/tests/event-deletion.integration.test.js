const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, beforeEach, describe, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const eventRoutes = require("../routes/events");
const { errorHandler } = require("../utils/errorHandler");
const { runPendingEventAssetCleanups } = require("../utils/eventDeletionService");
const storage = require("../utils/storageService");
const Event = require("../models/Event");
const User = require("../models/User");
const Form = require("../models/Form");
const Community = require("../models/Community");
const Submission = require("../models/Submission");
const Message = require("../models/Message");
const EventAssetCleanup = require("../models/EventAssetCleanup");

const eventOwnedModels = [
  require("../models/Track"),
  require("../models/Round"),
  require("../models/Registration"),
  Submission,
  Form,
  require("../models/ScheduledEmail"),
  require("../models/Announcement"),
  Community,
  require("../models/TeamRequest"),
];
const FormResponse = require("../models/FormResponse");
const Poll = require("../models/Poll");
const models = [Event, User, EventAssetCleanup, ...eventOwnedModels, FormResponse, Message, Poll];
const mongoUri = process.env.TEST_MONGO_URI;
const bannerUrl = "https://res.cloudinary.com/test/image/upload/v1/events/banner.png";
const submissionUrl = "https://res.cloudinary.com/test/image/upload/v1/events/entry.pdf";
const attachmentUrl = "https://res.cloudinary.com/test/image/upload/v1/events/message.png";
const assetUrls = [bannerUrl, submissionUrl, attachmentUrl];

async function seedEvent(organizer) {
  // Seed the stored ownership relationships directly. The test exercises deletion
  // independently of the validation rules of unrelated creation endpoints.
  const { insertedId: event } = await Event.collection.insertOne({ organizer, bannerUrl });
  const records = [[Event, event]];
  let form;
  let community;
  for (const model of eventOwnedModels) {
    const doc = { event };
    if (model === Submission) doc.fileUrl = submissionUrl;
    const { insertedId } = await model.collection.insertOne(doc);
    records.push([model, insertedId]);
    if (model === Form) form = insertedId;
    if (model === Community) community = insertedId;
  }

  for (const [model, doc] of [
    [FormResponse, { form }],
    [Message, { community, attachments: [{ url: attachmentUrl }, { url: bannerUrl }] }],
    [Poll, { community }],
  ]) {
    const { insertedId } = await model.collection.insertOne(doc);
    records.push([model, insertedId]);
  }
  return { event, records };
}

async function assertRecords(records, expectedCount) {
  for (const [model, id] of records) {
    assert.equal(await model.countDocuments({ _id: id }), expectedCount, model.modelName);
  }
}

describe("event deletion and asset cleanup", { skip: !mongoUri && "TEST_MONGO_URI is required" }, () => {
  let server;
  let baseUrl;
  let organizer;
  let token;
  const originalSecret = process.env.JWT_SECRET;

  before(async () => {
    process.env.JWT_SECRET ||= "event-deletion-integration-test-secret";
    await mongoose.connect(mongoUri, {
      dbName: "event_deletion_test_" + new mongoose.Types.ObjectId().toString(),
    });
    // Create collections and indexes before the first transaction.
    await Promise.all(models.map((model) => model.init()));

    const app = express();
    app.use("/api/events", eventRoutes);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = "http://127.0.0.1:" + server.address().port;
  });

  beforeEach(async () => {
    await Promise.all(models.map((model) => model.deleteMany({})));
    ({ insertedId: organizer } = await User.collection.insertOne({
      role: "organizer",
      isVerified: true,
    }));
    token = jwt.sign({ id: organizer.toString() }, process.env.JWT_SECRET);
  });

  after(async () => {
    try {
      if (server) await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
      if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
      if (originalSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = originalSecret;
    }
  });

  function requestDeletion(event) {
    return fetch(baseUrl + "/api/events/" + event, {
      method: "DELETE",
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(10000),
    });
  }

  test("commits the full cascade before responding or deleting assets", async (t) => {
    const target = await seedEvent(organizer);
    const unrelated = await seedEvent(organizer);
    const provider = t.mock.method(storage, "delete", async () => {
      assert.equal(await Event.countDocuments({ _id: target.event }), 0);
      return true;
    });
    const deleteOne = Event.deleteOne.bind(Event);
    const reachedFinalWrite = Promise.withResolvers();
    const releaseTransaction = Promise.withResolvers();
    t.mock.method(Event, "deleteOne", async (...args) => {
      const result = await deleteOne(...args);
      reachedFinalWrite.resolve();
      await releaseTransaction.promise;
      return result;
    });

    let responseReceived = false;
    const responsePromise = requestDeletion(target.event).then((response) => {
      responseReceived = true;
      return response;
    });
    try {
      await Promise.race([
        reachedFinalWrite.promise,
        responsePromise.then(() => assert.fail("responded before the final transaction write")),
      ]);
      await assertRecords(target.records, 1);
      assert.equal(await EventAssetCleanup.countDocuments({ eventId: target.event }), 0);
      assert.equal(responseReceived, false);
      assert.equal(provider.mock.callCount(), 0);
    } finally {
      releaseTransaction.resolve();
      await responsePromise;
    }

    const response = await responsePromise;
    assert.equal(response.status, 200);
    assert.equal((await response.json()).success, true);
    await assertRecords(target.records, 0);
    await assertRecords(unrelated.records, 1);
    assert.deepEqual(provider.mock.calls.map(({ arguments: [url] }) => url), assetUrls);
    const cleanup = await EventAssetCleanup.findOne({ eventId: target.event });
    assert.equal(cleanup.status, "completed");
    assert.deepEqual(cleanup.urls, assetUrls);
  });

  test("rolls back the cascade and outbox when a database operation fails", async (t) => {
    const target = await seedEvent(organizer);
    const provider = t.mock.method(storage, "delete", async () => true);
    const deleteOne = Event.deleteOne.bind(Event);
    const finalWrite = t.mock.method(Event, "deleteOne", async (...args) => {
      await deleteOne(...args);
      throw new Error("Injected database failure inside the transaction");
    });

    const response = await requestDeletion(target.event);
    assert.equal(response.status, 500);
    assert.equal((await response.json()).success, false);
    assert.equal(finalWrite.mock.callCount(), 1);
    await assertRecords(target.records, 1);
    assert.equal(await EventAssetCleanup.countDocuments({ eventId: target.event }), 0);
    assert.equal(provider.mock.callCount(), 0);
  });

  test("retries failed storage cleanup and safely repeats prior deletions", async (t) => {
    const target = await seedEvent(organizer);
    const remainingAssets = new Set(assetUrls);
    let failuresLeft = 2;
    const provider = t.mock.method(storage, "delete", async (url) => {
      if (url === submissionUrl && failuresLeft > 0) {
        failuresLeft--;
        throw new Error("Storage provider unavailable");
      }
      // The local provider returns false when a retry sees an absent file.
      return remainingAssets.delete(url);
    });

    const response = await requestDeletion(target.event);
    assert.equal(response.status, 200);
    await response.json();
    await assertRecords(target.records, 0);
    let cleanup = await EventAssetCleanup.findOne({ eventId: target.event });
    const cleanupId = cleanup._id;
    for (const attempts of [1, 2]) {
      assert.equal(cleanup.status, "pending");
      assert.equal(cleanup.attempts, attempts);
      assert.equal(cleanup.leaseUntil, null);
      assert.match(cleanup.lastError, /Storage provider unavailable/);
      assert.ok(cleanup.nextRetryAt instanceof Date);
      assert.deepEqual(await runPendingEventAssetCleanups(new Date(0)), []);
      await EventAssetCleanup.updateOne({ _id: cleanupId }, { nextRetryAt: new Date(0) });
      assert.deepEqual(await runPendingEventAssetCleanups(), [attempts === 2]);
      cleanup = await EventAssetCleanup.findById(cleanupId);
    }

    assert.equal(cleanup.status, "completed");
    assert.equal(cleanup.lastError, "");
    assert.equal(remainingAssets.size, 0);
    assert.deepEqual(provider.mock.calls.map(({ arguments: [url] }) => url), [
      bannerUrl, submissionUrl, bannerUrl, submissionUrl, ...assetUrls,
    ]);
    assert.deepEqual(await runPendingEventAssetCleanups(), []);
    assert.equal(provider.mock.callCount(), 7);
  });

  test("recovers an expired processing lease without taking active work", async (t) => {
    const provider = t.mock.method(storage, "delete", async () => true);
    const cleanup = await EventAssetCleanup.create({
      eventId: new mongoose.Types.ObjectId(),
      urls: [bannerUrl],
      status: "processing",
      nextRetryAt: new Date(0),
      leaseUntil: new Date(Date.now() + 60000),
    });

    assert.deepEqual(await runPendingEventAssetCleanups(), []);
    assert.equal(provider.mock.callCount(), 0);
    await EventAssetCleanup.updateOne({ _id: cleanup._id }, { leaseUntil: new Date(0) });

    assert.deepEqual(await runPendingEventAssetCleanups(), [true]);
    const completed = await EventAssetCleanup.findById(cleanup._id);
    assert.equal(completed.status, "completed");
    assert.equal(completed.leaseUntil, null);
    assert.deepEqual(await runPendingEventAssetCleanups(), []);
    assert.equal(provider.mock.callCount(), 1);
  });
});
