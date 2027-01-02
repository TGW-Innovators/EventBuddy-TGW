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

 test("nearby All filters include only public lifecycle states (#155)", async (t) => {
  const builder = { sort: () => builder, limit: () => builder, populate: () => builder, lean: async () => [] };
  const find = t.mock.method(Event, "find", () => builder);
  assert.equal((await invokeNearby({ category: "all", status: "all" })).status, 200);
  assert.deepEqual(find.mock.calls[0].arguments[0], { visibility: "public", status: { $in: ["published", "ongoing", "completed"] } });
  for (const status of ["draft", "cancelled", "unknown"]) {
    assert.equal((await invokeNearby({ status })).status, 400);
  }
  assert.equal(find.mock.callCount(), 1);
});

describe("Nearby Events Sort Options (#401)", () => {
  function mockSortQueries(t, { located = [], virtual = [], found = [] } = {}) {
    const populate = t.mock.method(Event, "populate", async (events) => events);
    const aggregate = t.mock.method(Event, "aggregate", async (pipeline) => {
      if (pipeline[0].$geoNear) return located;
      if (pipeline[0].$match?.eventType === "virtual") return virtual;
      return found;
    });
    const builder = {
      sort: t.mock.fn(() => builder),
      limit: t.mock.fn(() => builder),
      populate: t.mock.fn(() => builder),
      lean: async () => found,
    };
    const find = t.mock.method(Event, "find", () => builder);
    return { aggregate, find, builder, populate };
  }

  test("sort=event-start orders dated events first, undated last, ties by _id, virtual included", async (t) => {
    const { aggregate } = mockSortQueries(t, {
      located: [
        { _id: "b", eventType: "physical", distanceMeters: 500, eventStart: new Date("2027-02-01T09:00:00Z") },
        { _id: "a", eventType: "hybrid", distanceMeters: 9000, eventStart: new Date("2027-02-01T09:00:00Z") },
        { _id: "z-undated", eventType: "physical", distanceMeters: 100, eventStart: null },
        { _id: "y-invalid", eventType: "physical", distanceMeters: 200, eventStart: "not-a-date" },
      ],
      virtual: [
        { _id: "c-virtual", eventType: "virtual", eventStart: new Date("2027-01-15T09:00:00Z") },
        { _id: "d-virtual-undated", eventType: "virtual" },
      ],
    });

    const res = await invokeNearby({ lat: "28.6", lng: "77.2", radius: "10", sort: "event-start" });

    assert.equal(res.status, 200);
    assert.equal(res.data.sort, "event-start");
    assert.deepEqual(
      res.data.events.map((event) => event._id),
      ["c-virtual", "a", "b", "d-virtual-undated", "y-invalid", "z-undated"],
    );
    // Radius filtering still applies to located events; virtual events bypass it.
    const locatedPipeline = aggregate.mock.calls[0].arguments[0];
    assert.equal(locatedPipeline[0].$geoNear.maxDistance, 10000);
    assert.deepEqual(locatedPipeline[2], {
      $sort: { __nearbySortDateMissing: 1, eventStart: 1, _id: 1 },
    });
    assert.deepEqual(locatedPipeline[3], { $limit: 100 });
    const virtualPipeline = aggregate.mock.calls[1].arguments[0];
    assert.equal(virtualPipeline[0].$match.eventType, "virtual");
    assert.deepEqual(virtualPipeline[2], {
      $sort: { __nearbySortDateMissing: 1, eventStart: 1, _id: 1 },
    });
  });

  test("sort=registration-close without coordinates sorts by registrationEnd, undated last in the query", async (t) => {
    const { aggregate, find } = mockSortQueries(t, {
      found: [
        { _id: "closing-soon", registrationEnd: new Date("2027-01-10T00:00:00Z") },
        { _id: "closing-later", registrationEnd: new Date("2027-01-20T00:00:00Z") },
        { _id: "no-deadline", registrationEnd: null },
      ],
    });

    const res = await invokeNearby({ sort: "registration-close" });

    assert.equal(res.status, 200);
    assert.equal(res.data.sort, "registration-close");
    assert.deepEqual(
      res.data.events.map((event) => [event._id, event.distanceKm]),
      [["closing-soon", null], ["closing-later", null], ["no-deadline", null]],
    );
    assert.equal(find.mock.callCount(), 0);
    const pipeline = aggregate.mock.calls[0].arguments[0];
    assert.deepEqual(pipeline[1], {
      $addFields: {
        __nearbySortDateMissing: {
          $cond: [{ $eq: [{ $type: "$registrationEnd" }, "date"] }, 0, 1],
        },
      },
    });
    assert.deepEqual(pipeline[2], {
      $sort: { __nearbySortDateMissing: 1, registrationEnd: 1, _id: 1 },
    });
    assert.deepEqual(pipeline[3], { $limit: 100 });
    assert.deepEqual(pipeline[4], { $project: { __nearbySortDateMissing: 0 } });
  });

  test("explicit sort=distance without coordinates keeps deterministic _id order", async (t) => {
    const { aggregate, builder } = mockSortQueries(t, { found: [{ _id: "only" }] });

    const res = await invokeNearby({ sort: "Distance" });

    assert.equal(res.status, 200);
    assert.equal(res.data.sort, "distance");
    assert.equal(aggregate.mock.callCount(), 0);
    assert.deepEqual(builder.sort.mock.calls[0].arguments, [{ _id: 1 }]);
  });

  test("rejects invalid sort names with 400 before querying", async (t) => {
    const { aggregate, find } = mockSortQueries(t);

    for (const sort of ["soonest", "", ["distance"], { $ne: null }]) {
      const res = await invokeNearby({ lat: "28.6", lng: "77.2", sort });
      assert.equal(res.status, 400, `sort=${JSON.stringify(sort)}`);
    }
    assert.equal(aggregate.mock.callCount(), 0);
    assert.equal(find.mock.callCount(), 0);
  });
});
