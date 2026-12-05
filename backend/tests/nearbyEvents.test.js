const { test, describe, beforeEach, afterEach } = require("node:test");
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
  let originalFind;

  beforeEach(() => {
    originalFind = Event.find;
  });

  afterEach(() => {
    Event.find = originalFind;
  });

  test("excludes physical events with default [0,0] or missing coordinates, keeps within-radius and virtual events", async () => {
    const mockEvents = [
      {
        _id: "near",
        title: "Near Physical",
        eventType: "physical",
        locationGeo: { type: "Point", coordinates: [77.209, 28.6139] }, // New Delhi (~0 km)
        toObject() { return this; },
      },
      {
        _id: "far",
        title: "Far Physical",
        eventType: "physical",
        locationGeo: { type: "Point", coordinates: [72.8777, 19.076] }, // Mumbai (~1150 km)
        toObject() { return this; },
      },
      {
        _id: "default-coords",
        title: "Unlocated Physical [0,0]",
        eventType: "physical",
        locationGeo: { type: "Point", coordinates: [0, 0] },
        toObject() { return this; },
      },
      {
        _id: "missing-coords",
        title: "Missing Geo Physical",
        eventType: "physical",
        toObject() { return this; },
      },
      {
        _id: "virtual",
        title: "Virtual Summit",
        eventType: "virtual",
        locationGeo: { type: "Point", coordinates: [0, 0] },
        toObject() { return this; },
      },
    ];

    Event.find = () => ({
      populate: async () => mockEvents,
    });

    const res = await invokeNearby({ lat: "28.6139", lng: "77.2090", radius: "25" });
    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);

    const ids = res.data.events.map((e) => e._id);
    assert.deepEqual(ids, ["near", "virtual"]);
    assert.equal(res.data.events[0].distanceKm, 0);
    assert.equal(res.data.events[1].distanceKm, 0);
  });

  test("rejects invalid latitude, longitude, radius, and partial coordinates with 400", async () => {
    Event.find = () => ({ populate: async () => [] });

    const badLat = await invokeNearby({ lat: "95", lng: "77.2", radius: "10" });
    assert.equal(badLat.status, 400);

    const badLng = await invokeNearby({ lat: "28.6", lng: "-190", radius: "10" });
    assert.equal(badLng.status, 400);

    const badRadius = await invokeNearby({ lat: "28.6", lng: "77.2", radius: "-5" });
    assert.equal(badRadius.status, 400);

    const partial = await invokeNearby({ lat: "28.6" });
    assert.equal(partial.status, 400);
  });
});
