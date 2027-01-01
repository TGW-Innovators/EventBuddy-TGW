const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, beforeEach, describe, test } = require("node:test");
const { randomUUID } = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const registrationRoutes = require("../routes/registrations");
const { errorHandler } = require("../utils/errorHandler");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const User = require("../models/User");

const { DEFAULT_REGISTRATIONS_PAGE_SIZE, MAX_REGISTRATIONS_PAGE_SIZE } = registrationRoutes;
const mongoUri = process.env.TEST_MONGO_URI;

const minute = (value) => new Date(Date.UTC(2026, 11, 1, 10, value));
const registrationId = (number) => new mongoose.Types.ObjectId(String(number).padStart(24, "0"));

describe("Event waitlist pagination against MongoDB (#309)", {
  skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server",
}, () => {
  let server;
  let baseUrl;
  let organizer;
  let event;
  const originalSecret = process.env.JWT_SECRET;

  before(async () => {
    process.env.JWT_SECRET ||= "waitlist-pagination-integration-test-secret";
    // MongoDB database names are limited to 63 characters; the UUID adds 36.
    await mongoose.connect(mongoUri, { dbName: `waitlist_pages_${randomUUID()}` });
    await Promise.all([Event.init(), Registration.init(), User.init()]);

    const app = express();
    app.use("/api/registrations", registrationRoutes);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = "http://127.0.0.1:" + server.address().port;
  });

  beforeEach(async () => {
    await Promise.all([Event, Registration, User].map((model) => model.deleteMany({})));
    organizer = await insertUser("organizer", "organizer");
    event = await insertEvent(organizer);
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

  async function insertUser(name, role = "participant") {
    const { insertedId } = await User.collection.insertOne({
      name,
      email: `${name}@example.test`,
      role,
      isVerified: true,
    });
    return insertedId;
  }

  async function insertEvent(owner) {
    const { insertedId } = await Event.collection.insertOne({
      title: "Waitlist event",
      description: "Waitlist pagination fixture",
      organizer: owner,
      status: "published",
      visibility: "public",
    });
    return insertedId;
  }

  function insertRegistrations(entries) {
    return Registration.collection.insertMany(entries.map((entry) => ({
      event,
      participant: new mongoose.Types.ObjectId(),
      registrationType: "solo",
      teamName: "",
      teamMembers: [],
      status: "waitlisted",
      ...entry,
    })));
  }

  function insertQueue(length) {
    return insertRegistrations(Array.from({ length }, (_, index) => ({
      _id: registrationId(index + 1),
      registeredAt: minute(index),
      waitlistedAt: minute(index),
    })));
  }

  async function getWaitlist(query = {}, { user = organizer, eventId = event } = {}) {
    const token = jwt.sign({ id: user.toString() }, process.env.JWT_SECRET);
    const response = await fetch(
      `${baseUrl}/api/registrations/event/${eventId}/waitlist?${new URLSearchParams(query)}`,
      { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000) }
    );
    return { status: response.status, body: await response.json() };
  }

  const ids = (body) => body.waitlist.map((entry) => entry._id);
  const positions = (body) => body.waitlist.map((entry) => entry.queuePosition);
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

  test("an empty waitlist is one empty page", async () => {
    const { status, body } = await getWaitlist();

    assert.equal(status, 200);
    assert.deepEqual(body, {
      success: true,
      count: 0,
      pendingOffers: [],
      waitlist: [],
      totalCount: 0,
      totalPages: 0,
      currentPage: 1,
      limit: DEFAULT_REGISTRATIONS_PAGE_SIZE,
      hasMore: false,
    });
  });

  test("a waitlist that fits one page counts only this event's waitlisted entries", async () => {
    const participant = await insertUser("waiting");
    await insertRegistrations([
      { participant, registeredAt: minute(0), waitlistedAt: minute(0) },
      {
        registrationType: "team",
        teamName: "Team One",
        teamMembers: ["a", "b", "c"].map((name) => ({ name, email: `${name}@example.test`, status: "accepted" })),
        registeredAt: minute(1),
        waitlistedAt: minute(1),
      },
      { status: "registered", registeredAt: minute(2), waitlistedAt: null },
      { status: "pending", registeredAt: minute(2), waitlistedAt: null },
      { status: "cancelled", registeredAt: minute(2), waitlistedAt: null },
      { event: await insertEvent(organizer), registeredAt: minute(0), waitlistedAt: minute(0) },
    ]);

    const { status, body } = await getWaitlist();

    assert.equal(status, 200);
    assert.equal(body.totalCount, 2);
    assert.equal(body.count, 2);
    assert.equal(body.totalPages, 1);
    assert.equal(body.hasMore, false);
    assert.deepEqual(positions(body), [1, 2]);
    assert.deepEqual(body.waitlist.map((entry) => entry.seatsRequired), [1, 3]);
    assert.equal(body.waitlist[0].participant.email, "waiting@example.test");
  });

  test("queue positions and totals stay global across pages", async () => {
    await insertQueue(45);

    const pages = [];
    for (const page of [1, 2, 3]) {
      const { status, body } = await getWaitlist({ page, limit: 20 });
      assert.equal(status, 200);
      assert.equal(body.currentPage, page);
      assert.equal(body.limit, 20);
      assert.equal(body.totalCount, 45);
      assert.equal(body.count, 45, "count is the whole queue, not the page length");
      assert.equal(body.totalPages, 3);
      pages.push(body);
    }

    assert.deepEqual(pages.map(positions), [range(1, 20), range(21, 40), range(41, 45)]);
    assert.deepEqual(pages.flatMap(ids), range(1, 45).map((number) => String(registrationId(number))));
    assert.deepEqual(pages.map((body) => body.hasMore), [true, true, false]);
  });

  test("the FIFO order holds wherever a page ends, also between identical timestamps", async () => {
    // Queue order: waitlistedAt, then registeredAt, then _id.
    const queue = [
      { _id: registrationId(9), waitlistedAt: minute(1), registeredAt: minute(5) },
      { _id: registrationId(8), waitlistedAt: minute(2), registeredAt: minute(1) },
      { _id: registrationId(3), waitlistedAt: minute(2), registeredAt: minute(3) },
      { _id: registrationId(4), waitlistedAt: minute(2), registeredAt: minute(3) },
      { _id: registrationId(5), waitlistedAt: minute(2), registeredAt: minute(3) },
      { _id: registrationId(2), waitlistedAt: minute(2), registeredAt: minute(4) },
      { _id: registrationId(1), waitlistedAt: minute(3), registeredAt: minute(0) },
    ];
    await insertRegistrations([4, 6, 2, 0, 3, 5, 1].map((index) => queue[index]));
    const expected = queue.map((entry) => String(entry._id));

    for (const limit of range(1, queue.length)) {
      const seen = [];
      for (let page = 1; seen.length < queue.length; page += 1) {
        const { body } = await getWaitlist({ page, limit });
        assert.deepEqual(positions(body), range(seen.length + 1, seen.length + ids(body).length));
        assert.equal(body.hasMore, page * limit < queue.length);
        seen.push(...ids(body));
      }
      assert.deepEqual(seen, expected, `page size ${limit}`);
    }
  });

  test("a page has 10 entries by default and never more than 50", async () => {
    await insertQueue(MAX_REGISTRATIONS_PAGE_SIZE + 5);

    const byDefault = await getWaitlist();
    assert.equal(byDefault.body.waitlist.length, DEFAULT_REGISTRATIONS_PAGE_SIZE);
    assert.equal(byDefault.body.hasMore, true);

    const largest = await getWaitlist({ limit: MAX_REGISTRATIONS_PAGE_SIZE });
    assert.equal(largest.body.waitlist.length, MAX_REGISTRATIONS_PAGE_SIZE);

    const tooLarge = await getWaitlist({ limit: MAX_REGISTRATIONS_PAGE_SIZE + 1 });
    assert.equal(tooLarge.status, 400);
    assert.equal(tooLarge.body.message, `Limit must not exceed ${MAX_REGISTRATIONS_PAGE_SIZE}.`);
  });

  test("invalid page and limit values are rejected", async () => {
    for (const value of ["0", "-1", "1.5", "abc", "20abc", "1e2", "99999999999999999999"]) {
      const badPage = await getWaitlist({ page: value });
      assert.equal(badPage.status, 400, `page=${value}`);
      assert.match(badPage.body.message, /^Page must be/);

      const badLimit = await getWaitlist({ limit: value });
      assert.equal(badLimit.status, 400, `limit=${value}`);
      assert.match(badLimit.body.message, /^Limit must be/);
    }

    assert.equal((await getWaitlist([["page", "1"], ["page", "2"]])).status, 400);
  });

  test("a page past the end is empty and its offset never reaches the database", async (t) => {
    await insertQueue(3);
    const find = t.mock.method(Registration, "find");

    for (const page of [2, Number.MAX_SAFE_INTEGER]) {
      const { status, body } = await getWaitlist({ page, limit: MAX_REGISTRATIONS_PAGE_SIZE });
      assert.equal(status, 200);
      assert.deepEqual(body.waitlist, []);
      assert.equal(body.totalCount, 3);
      assert.equal(body.currentPage, page);
      assert.equal(body.hasMore, false);
    }
    // The endpoint still reads pending offers for organizer visibility, but it
    // must not execute the paginated FIFO waitlist query for an out-of-range page.
    const waitlistQueries = find.mock.calls.filter((call) => call.arguments[0]?.status === "waitlisted");
    assert.equal(waitlistQueries.length, 0);
  });

  test("a page is read in index order without loading the rest of the queue", async (t) => {
    await insertQueue(45);
    const find = t.mock.method(Registration, "find");

    await getWaitlist({ page: 2, limit: 10 });

    const query = find.mock.calls[0].result;
    assert.deepEqual(query.getOptions().sort, { waitlistedAt: 1, registeredAt: 1, _id: 1 });
    const { executionStats } = await query.clone().explain("executionStats");
    assert.equal(executionStats.nReturned, 10);
    assert.ok(executionStats.totalDocsExamined <= 20, `read ${executionStats.totalDocsExamined} of 45 entries`);
  });

  test("only the event's organizer and admins can read the waitlist", async () => {
    await insertQueue(1);

    const otherOrganizer = await getWaitlist({}, { user: await insertUser("other", "organizer") });
    assert.equal(otherOrganizer.status, 403);
    assert.equal(otherOrganizer.body.waitlist, undefined);

    const participant = await getWaitlist({}, { user: await insertUser("participant") });
    assert.equal(participant.status, 403);

    const admin = await getWaitlist({}, { user: await insertUser("admin", "admin") });
    assert.equal(admin.status, 200);
    assert.equal(admin.body.waitlist.length, 1);

    const missing = await getWaitlist({}, { eventId: new mongoose.Types.ObjectId() });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.message, "Event not found.");
  });
});
