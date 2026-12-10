const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const Event = require("../models/Event");
const eventsRouter = require("../routes/events");
const { errorHandler } = require("../utils/errorHandler");

async function invokeNearby(query = {}) {
  return new Promise((resolve) => {
    const req = {
      method: "GET",
      url: "/nearby",
      originalUrl: "/api/events/nearby",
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

describe("Nearby Events Coordinate Filtering & Validation (#31)", () => {
  function mockEventQueries(t, { located = [], found = [] } = {}) {
    const populate = t.mock.method(Event, "populate", async (events) => events);
    const aggregate = t.mock.method(Event, "aggregate", async () => located);
    const builder = {
      sort: t.mock.fn(() => builder),
      limit: t.mock.fn(() => builder),
      populate: t.mock.fn(() => builder),
      lean: async () => found,
    };
    const find = t.mock.method(Event, "find", () => builder);
    return { aggregate, find, builder, populate };
  }

  test("queries the spatial index within the radius and includes virtual events", async (t) => {
    const { aggregate, find, builder, populate } = mockEventQueries(t, {
      located: [{ _id: "located", eventType: "hybrid", distanceMeters: 1650 }],
      found: [{ _id: "virtual", eventType: "virtual" }],
    });

    const res = await invokeNearby({
      lat: "28.6139", lng: "77.2090", radius: "25", category: "Education", status: "Published",
      search: "AI summit",
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.data.events, [
      { _id: "virtual", eventType: "virtual", distanceKm: 0 },
      { _id: "located", eventType: "hybrid", distanceKm: 1.7 },
    ]);
    assert.equal(res.data.count, 2);
    assert.deepEqual(res.data.userLocation, { lat: 28.6139, lng: 77.209, radiusKm: 25 });
    const filters = {
      visibility: "public",
      status: { $eq: "published" },
      category: { $eq: "education" },
      title: { $regex: "AI summit", $options: "i" },
    };
    assert.deepEqual(aggregate.mock.calls[0].arguments[0], [
      {
        $geoNear: {
          near: { type: "Point", coordinates: [77.209, 28.6139] },
          key: "locationGeo",
          spherical: true,
          distanceField: "distanceMeters",
          maxDistance: 25000,
          query: {
            ...filters,
            eventType: { $in: ["physical", "hybrid", null] },
            "locationGeo.coordinates": { $exists: true, $ne: [0, 0] },
          },
        },
      },
      { $sort: { distanceMeters: 1, _id: 1 } },
      { $limit: 100 },
    ]);
    assert.deepEqual(find.mock.calls[0].arguments[0], { ...filters, eventType: "virtual" });
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [{ _id: 1 }]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [100]);
    assert.deepEqual(populate.mock.calls[0].arguments[1], { path: "organizer", select: "name email" });
  });

  test("limits the combined results and breaks equal-distance ties by ID", async (t) => {
    const located = Array.from({ length: 100 }, (_, i) => ({
      _id: String(i).padStart(3, "0"), distanceMeters: 100,
    }));
    const { populate } = mockEventQueries(t, { located, found: [{ _id: "virtual" }] });

    const res = await invokeNearby({ lat: "28.6", lng: "77.2" });

    assert.equal(res.status, 200);
    assert.equal(res.data.count, 100);
    assert.equal(res.data.events[0]._id, "virtual");
    assert.equal(res.data.events[1]._id, "000");
    assert.equal(res.data.events.at(-1)._id, "098");
    assert.equal(populate.mock.calls[0].arguments[0].length, 100);
  });

  test("returns no nearby events when a title search has no matches", async (t) => {
    const { aggregate, find } = mockEventQueries(t);

    const res = await invokeNearby({ lat: "28.6", lng: "77.2", search: "No matching event" });

    assert.equal(res.status, 200);
    assert.deepEqual(res.data.events, []);
    assert.equal(res.data.count, 0);
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][0].$geoNear.query.title, {
      $regex: "No matching event",
      $options: "i",
    });
    assert.deepEqual(find.mock.calls[0].arguments[0].title, {
      $regex: "No matching event",
      $options: "i",
    });
  });

  test("limits coordinate-free results and returns no distance", async (t) => {
    const { aggregate, builder } = mockEventQueries(t, { found: [{ _id: "unlocated" }] });

    const res = await invokeNearby();

    assert.equal(res.status, 200);
    assert.deepEqual(res.data.events, [{ _id: "unlocated", distanceKm: null }]);
    assert.equal(aggregate.mock.callCount(), 0);
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [{ _id: 1 }]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [100]);
  });

  test("rejects invalid latitude, longitude, radius, and partial coordinates with 400", async (t) => {
    const { aggregate, find } = mockEventQueries(t);

    const badLat = await invokeNearby({ lat: "95", lng: "77.2", radius: "10" });
    assert.equal(badLat.status, 400);

    const badLng = await invokeNearby({ lat: "28.6", lng: "-190", radius: "10" });
    assert.equal(badLng.status, 400);

    const badRadius = await invokeNearby({ lat: "28.6", lng: "77.2", radius: "-5" });
    assert.equal(badRadius.status, 400);

    const partial = await invokeNearby({ lat: "28.6" });
    assert.equal(partial.status, 400);

    const badStatus = await invokeNearby({ status: ["published"] });
    assert.equal(badStatus.status, 400);

    const badSearch = await invokeNearby({ search: ["hackathon"] });
    assert.equal(badSearch.status, 400);
    assert.equal(aggregate.mock.callCount(), 0);
    assert.equal(find.mock.callCount(), 0);
  });
});
