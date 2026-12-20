const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const Event = require("../models/Event");
const Track = require("../models/Track");
const eventsRouter = require("../routes/events");
const { MAX_DISCOVERY_PAGE_SIZE, DEFAULT_DISCOVERY_PAGE_SIZE } = eventsRouter;
const { errorHandler } = require("../utils/errorHandler");

async function invokeDiscovery(query = {}) {
  return new Promise((resolve) => {
    const req = {
      method: "GET",
      url: "/",
      originalUrl: "/api/events",
      query,
      headers: {},
    };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, data });
      },
    };
    eventsRouter.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      }
    });
  });
}

function eventDoc(id) {
  return { _id: id, title: `Event ${id}`, toObject: () => ({ _id: id, title: `Event ${id}` }) };
}

function mockDiscoveryQueries(t, { events = [], totalCount = events.length, trackRows = [] } = {}) {
  const countDocuments = t.mock.method(Event, "countDocuments", async () => totalCount);
  const builder = {
    populate: t.mock.fn(() => builder),
    sort: t.mock.fn(() => builder),
    skip: t.mock.fn(() => builder),
    limit: t.mock.fn(async () => events),
  };
  const find = t.mock.method(Event, "find", () => builder);
  const aggregate = t.mock.method(Track, "aggregate", async () => trackRows);
  const trackCountDocuments = t.mock.method(Track, "countDocuments", async () => {
    throw new Error("Track.countDocuments must not be called per event");
  });
  return { countDocuments, find, builder, aggregate, trackCountDocuments };
}

describe("Public event discovery pagination and track counts (#115)", () => {
  test("uses page 1 and the default page size when pagination is omitted", async (t) => {
    const { builder } = mockDiscoveryQueries(t, { events: [eventDoc("e1")] });

    const res = await invokeDiscovery();

    assert.equal(res.status, 200);
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [0]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [DEFAULT_DISCOVERY_PAGE_SIZE]);
    assert.equal(res.data.currentPage, 1);
  });

  test("applies valid page and limit values to skip and limit", async (t) => {
    const { builder } = mockDiscoveryQueries(t, { events: [eventDoc("e7")], totalCount: 7 });

    const res = await invokeDiscovery({ page: "3", limit: "3" });

    assert.equal(res.status, 200);
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [6]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [3]);
    assert.equal(res.data.currentPage, 3);
    assert.equal(res.data.totalPages, 3);
    assert.equal(res.data.totalCount, 7);
  });

  test("accepts the documented maximum page size", async (t) => {
    const { builder } = mockDiscoveryQueries(t);

    const res = await invokeDiscovery({ limit: String(MAX_DISCOVERY_PAGE_SIZE) });

    assert.equal(res.status, 200);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [MAX_DISCOVERY_PAGE_SIZE]);
  });

  test("rejects a limit above the maximum page size with HTTP 400", async (t) => {
    const { find } = mockDiscoveryQueries(t);

    const res = await invokeDiscovery({ limit: String(MAX_DISCOVERY_PAGE_SIZE + 1) });

    assert.equal(res.status, 400);
    assert.equal(res.data.message, `Limit must not exceed ${MAX_DISCOVERY_PAGE_SIZE}.`);
    assert.equal(find.mock.callCount(), 0);
  });

  for (const [name, value] of [
    ["zero", "0"],
    ["negative", "-2"],
    ["decimal", "1.5"],
    ["non-numeric", "abc"],
    ["repeated (array)", ["1", "2"]],
    ["unsafe integer", "99999999999999999999"],
  ]) {
    test(`rejects a ${name} page value with HTTP 400`, async (t) => {
      const { find } = mockDiscoveryQueries(t);

      const res = await invokeDiscovery({ page: value });

      assert.equal(res.status, 400);
      assert.equal(res.data.message, "Page must be a positive integer.");
      assert.equal(find.mock.callCount(), 0);
    });

    test(`rejects a ${name} limit value with HTTP 400`, async (t) => {
      const { find } = mockDiscoveryQueries(t);

      const res = await invokeDiscovery({ limit: value });

      assert.equal(res.status, 400);
      assert.equal(res.data.message, "Limit must be a positive integer.");
      assert.equal(find.mock.callCount(), 0);
    });
  }

  test("retrieves track counts with one grouped query instead of one query per event", async (t) => {
    const { aggregate, trackCountDocuments } = mockDiscoveryQueries(t, {
      events: [eventDoc("e1"), eventDoc("e2"), eventDoc("e3")],
      trackRows: [
        { _id: "e1", count: 4 },
        { _id: "e3", count: 1 },
      ],
    });

    const res = await invokeDiscovery();

    assert.equal(res.status, 200);
    assert.equal(aggregate.mock.callCount(), 1);
    assert.equal(trackCountDocuments.mock.callCount(), 0);
    assert.deepEqual(aggregate.mock.calls[0].arguments[0], [
      { $match: { event: { $in: ["e1", "e2", "e3"] } } },
      { $group: { _id: "$event", count: { $sum: 1 } } },
    ]);
    assert.deepEqual(
      res.data.events.map(({ _id, trackCount }) => ({ _id, trackCount })),
      [
        { _id: "e1", trackCount: 4 },
        { _id: "e2", trackCount: 0 },
        { _id: "e3", trackCount: 1 },
      ]
    );
  });

  test("skips the track query when the page has no events", async (t) => {
    const { aggregate } = mockDiscoveryQueries(t, { events: [], totalCount: 0 });

    const res = await invokeDiscovery({ page: "5" });

    assert.equal(res.status, 200);
    assert.equal(aggregate.mock.callCount(), 0);
    assert.deepEqual(res.data.events, []);
    assert.equal(res.data.totalPages, 0);
  });

  test("preserves public visibility, published default status and event sorting", async (t) => {
    const { countDocuments, find, builder } = mockDiscoveryQueries(t);

    await invokeDiscovery({ category: "hackathon", page: "2", limit: "5" });

    const expectedQuery = { status: "published", visibility: "public", category: { $eq: "hackathon" } };
    assert.deepEqual(countDocuments.mock.calls[0].arguments[0], expectedQuery);
    assert.deepEqual(find.mock.calls[0].arguments[0], expectedQuery);
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [{ eventStart: 1 }]);
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [5]);
  });
});
