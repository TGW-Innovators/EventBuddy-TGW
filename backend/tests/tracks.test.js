process.env.NODE_ENV = "test";
const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const Event = require("../models/Event");
const Track = require("../models/Track");
const Submission = require("../models/Submission");
const { errorHandler } = require("../utils/errorHandler");

describe("Track mutation authorization", () => {
  let server, base, writes, track, referenced;
  const originals = [User.findById, Event.findById, Track.findById, Track.create, Track.findByIdAndDelete, Submission.exists];
  before(async () => {
    process.env.JWT_SECRET ||= "test-jwt-secret-key-minimum-32-chars";
    User.findById = id => ({ select: async () => ({
      _id: id, role: id === "admin" ? "admin" : id === "participant" ? "participant" : "organizer",
      isVerified: id !== "unverified"
    }) });
    Event.findById = async id => id === "event" ? { organizer: "owner" } : null;
    Track.findById = async id => id === "track" ? track : null;
    Track.create = async data => { writes++; return data; };
    Track.findByIdAndDelete = async () => { writes++; };
    Submission.exists = async query => referenced && query.track === "track" ? { _id: "submission" } : null;
    const app = express();
    app.use(express.json());
    app.use("/api/tracks", require("../routes/tracks"));
    app.use(errorHandler);
    await new Promise(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
    base = "http://127.0.0.1:" + server.address().port + "/api/tracks";
  });
  beforeEach(() => {
    writes = 0;
    referenced = false;
    track = { _id: "track", event: "event", name: "Original", save: async () => { writes++; } };
  });
  after(async () => {
    [User.findById, Event.findById, Track.findById, Track.create, Track.findByIdAndDelete, Submission.exists] = originals;
    if (server) await new Promise(resolve => server.close(resolve));
  });
  async function request(method, user, eventId = "event", trackId = "track") {
    const headers = { "Content-Type": "application/json" };
    if (user) headers.Authorization = "Bearer " + jwt.sign({ id: user }, process.env.JWT_SECRET);
    return fetch(base + (method === "POST" ? "" : "/" + trackId), {
      method, headers,
      body: method === "DELETE" ? undefined : JSON.stringify({ eventId, name: "Updated" })
    });
  }
  for (const method of ["POST", "PUT", "DELETE"]) {
    for (const [user, expected] of [["admin", method === "POST" ? 201 : 200], ["owner", method === "POST" ? 201 : 200], ["other", 403], ["participant", 403], ["unverified", 403], [null, 401]]) {
      test(method + " as " + user, async () => {
        const response = await request(method, user);
        assert.equal(response.status, expected);
        await response.json();
        assert.equal(writes, expected < 300 ? 1 : 0);
      });
    }
    test(method + " rejects missing parent event even for admin", async () => {
      track.event = "missing";
      const response = await request(method, "admin", "missing");
      assert.equal(response.status, 403);
      await response.json();
      assert.equal(writes, 0);
    });
  }
  for (const method of ["PUT", "DELETE"]) {
    test(method + " returns 404 for missing track", async () => {
      const response = await request(method, "admin", "event", "missing");
      assert.equal(response.status, 404);
      await response.json();
      assert.equal(writes, 0);
    });
  }
  test("DELETE keeps a track that submissions use", async () => {
    referenced = true;
    const response = await request("DELETE", "owner");
    assert.equal(response.status, 409);
    assert.match((await response.json()).message, /has submissions/);
    assert.equal(writes, 0);
  });
});
