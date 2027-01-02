const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, beforeEach, describe, test } = require("node:test");
const { randomUUID } = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const announcementRoutes = require("../routes/announcements");
const { errorHandler } = require("../utils/errorHandler");
const { DEFAULT_ANNOUNCEMENT_LIMIT } = require("../utils/announcementPagination");
const Announcement = require("../models/Announcement");
const Event = require("../models/Event");
const User = require("../models/User");

const mongoUri = process.env.TEST_MONGO_URI;
const minute = (value) => new Date(Date.UTC(2026, 11, 1, 10, value));
const objectId = (number) => new mongoose.Types.ObjectId(String(number).padStart(24, "0"));

describe("Announcement history pagination against MongoDB (#382)", {
  skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server",
}, () => {
  let server;
  let baseUrl;
  let organizer;
  let event;
  const originalSecret = process.env.JWT_SECRET;

  before(async () => {
    process.env.JWT_SECRET ||= "announcement-pagination-integration-secret";
    // MongoDB database names are limited to 63 characters; the UUID adds 36.
    await mongoose.connect(mongoUri, { dbName: `announcement_pages_${randomUUID()}` });
    await Promise.all([Announcement.init(), Event.init(), User.init()]);

    const app = express();
    app.use("/api/announcements", announcementRoutes);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = "http://127.0.0.1:" + server.address().port;
  });

  beforeEach(async () => {
    await Promise.all([Announcement, Event, User].map((model) => model.deleteMany({})));
    ({ insertedId: organizer } = await User.collection.insertOne({
      name: "organizer",
      email: "organizer@example.test",
      role: "organizer",
      isVerified: true,
    }));
    ({ insertedId: event } = await Event.collection.insertOne({
      title: "Announcement event",
      organizer,
      status: "published",
      visibility: "public",
    }));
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

  const insert = (...entries) => Announcement.collection.insertMany(entries.map((entry) => ({
    event,
    author: organizer,
    title: "Title",
    body: "Body",
    priority: "normal",
    isPinned: false,
    visibleTo: "all",
    ...entry,
  })));

  async function getPage(query = {}, { guest = false } = {}) {
    const headers = guest
      ? {}
      : { Authorization: "Bearer " + jwt.sign({ id: organizer.toString() }, process.env.JWT_SECRET) };
    const response = await fetch(
      `${baseUrl}/api/announcements/event/${event}?${new URLSearchParams(query)}`,
      { headers, signal: AbortSignal.timeout(10000) }
    );
    return { status: response.status, body: await response.json() };
  }

  const ids = (body) => body.announcements.map((item) => Number(item._id));

  async function readAll(limit, { between, ...options } = {}) {
    const pages = [];
    let cursor = "";
    do {
      const { status, body } = await getPage({ limit, cursor }, options);
      assert.equal(status, 200);
      pages.push(ids(body));
      cursor = body.pagination.nextCursor;
      if (between && pages.length === 1) await between();
    } while (cursor);
    return pages;
  }

  test("an event without announcements returns one empty page", async () => {
    const { status, body } = await getPage();
    assert.equal(status, 200);
    assert.deepEqual(body, {
      success: true,
      announcements: [],
      pagination: { limit: DEFAULT_ANNOUNCEMENT_LIMIT, hasMore: false, nextCursor: null },
    });
  });

  test("a single full page has no continuation and keeps the author", async () => {
    await insert({ _id: objectId(1), createdAt: minute(1) }, { _id: objectId(2), createdAt: minute(2) });
    const { body } = await getPage({ limit: 2 });
    assert.deepEqual(ids(body), [2, 1]);
    assert.deepEqual(body.pagination, { limit: 2, hasMore: false, nextCursor: null });
    assert.equal(body.announcements[0].author.name, "organizer");
  });

  test("bounds the default page and continues to the end", async () => {
    const total = DEFAULT_ANNOUNCEMENT_LIMIT + 3;
    await insert(...Array.from({ length: total }, (_, index) => ({
      _id: objectId(index + 1),
      createdAt: minute(index),
    })));
    const first = await getPage();
    assert.equal(first.body.announcements.length, DEFAULT_ANNOUNCEMENT_LIMIT);
    assert.equal(first.body.pagination.hasMore, true);
    const second = await getPage({ cursor: first.body.pagination.nextCursor });
    assert.deepEqual(ids(second.body), [3, 2, 1]);
    assert.equal(second.body.pagination.nextCursor, null);
  });

  test("keeps pinned-first, newest-first order across every page boundary", async () => {
    await insert(
      { _id: objectId(1), createdAt: minute(1), isPinned: true },
      { _id: objectId(2), createdAt: minute(2) },
      { _id: objectId(3), createdAt: minute(3), isPinned: true },
      { _id: objectId(4), createdAt: minute(4) },
      { _id: objectId(5), createdAt: minute(5), isPinned: true },
      { _id: objectId(6), createdAt: minute(6) }
    );
    for (const limit of [1, 2, 3, 4, 5, 6]) {
      assert.deepEqual((await readAll(limit)).flat(), [5, 3, 1, 6, 4, 2], `limit ${limit}`);
    }
  });

  test("breaks ties on _id when announcements share a timestamp", async () => {
    await insert(...[1, 2, 3, 4, 5].map((number) => ({
      _id: objectId(number),
      createdAt: minute(0),
      isPinned: number > 3,
    })));
    assert.deepEqual(await readAll(2), [[5, 4], [3, 2], [1]]);
  });

  test("announcements published or deleted between requests do not shift later pages", async () => {
    await insert(...[1, 2, 3, 4, 5].map((number) => ({ _id: objectId(number), createdAt: minute(number) })));
    const pages = await readAll(2, {
      between: async () => {
        await insert(
          { _id: objectId(8), createdAt: minute(8) },
          { _id: objectId(9), createdAt: minute(9), isPinned: true }
        );
        // The announcement the cursor points at
        await Announcement.deleteOne({ _id: objectId(4) });
      },
    });
    assert.deepEqual(pages, [[5, 4], [3, 2], [1]]);
  });

  test("every page is filtered by audience", async () => {
    await insert(
      { _id: objectId(1), createdAt: minute(1) },
      { _id: objectId(2), createdAt: minute(2), visibleTo: "registered" },
      { _id: objectId(3), createdAt: minute(3) },
      { _id: objectId(4), createdAt: minute(4), visibleTo: "shortlisted", isPinned: true },
      { _id: objectId(5), createdAt: minute(5) }
    );
    assert.deepEqual((await readAll(1, { guest: true })).flat(), [5, 3, 1]);
  });

  test("rejects invalid parameters with HTTP 400", async () => {
    for (const query of [{ limit: 0 }, { limit: 51 }, { limit: "abc" }, { cursor: "%%%" }, { cursor: "abc" }]) {
      const { status, body } = await getPage(query);
      assert.equal(status, 400, JSON.stringify(query));
      assert.equal(body.success, false);
    }
  });

  test("the feed query is answered by the index without an in-memory sort", async () => {
    await insert({ _id: objectId(1), createdAt: minute(1) });
    const plan = await Announcement.find({ event, visibleTo: { $in: ["all"] } })
      .sort({ isPinned: -1, createdAt: -1, _id: -1 })
      .explain("queryPlanner");
    const winning = JSON.stringify(plan.queryPlanner.winningPlan);
    assert.match(winning, /IXSCAN/);
    assert.doesNotMatch(winning, /"stage":"SORT"/);
  });
});
