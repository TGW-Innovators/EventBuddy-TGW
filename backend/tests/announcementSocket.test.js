process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const Announcement = require("../models/Announcement");
const socketModule = require("../socket");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result) {
  const q = {
    select: () => q,
    populate: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return q;
}

describe("Announcement update/delete socket broadcasts (#302)", () => {
  let server;
  let baseUrl;
  let store;
  let deletedIds;
  let emitted;

  const users = {
    "u-author": { _id: "u-author", role: "organizer", email: "org@eb.test", isVerified: true },
    "u-other": { _id: "u-other", role: "organizer", email: "other@eb.test", isVerified: true },
  };

  const orig = {
    userFindById: User.findById,
    announcementFindById: Announcement.findById,
  };

  const signToken = (id) =>
    jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });

  function makeAnnouncementDoc(record) {
    const doc = {
      ...record,
      save: async () => {
        store[doc._id] = {
          ...store[doc._id],
          title: doc.title,
          body: doc.body,
          priority: doc.priority,
          isPinned: doc.isPinned,
          visibleTo: doc.visibleTo,
        };
        return doc;
      },
      populate: async () => doc,
      deleteOne: async () => {
        deletedIds.push(doc._id);
        delete store[doc._id];
      },
    };
    return doc;
  }

  before(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    User.findById = (id) => makeQuery(users[String(id)] || null);
    Announcement.findById = async (id) => {
      const record = store[String(id)];
      return record ? makeAnnouncementDoc(record) : null;
    };

    const router = require("../routes/announcements");
    const app = express();
    app.use(express.json());
    app.use("/api/announcements", router);
    app.use(errorHandler);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    User.findById = orig.userFindById;
    Announcement.findById = orig.announcementFindById;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach((t) => {
    deletedIds = [];
    emitted = [];
    store = {
      "ann-all": {
        _id: "ann-all",
        event: "evt-1",
        author: "u-author",
        title: "Original",
        body: "Body",
        priority: "urgent",
        isPinned: true,
        visibleTo: "all",
      },
      "ann-reg": {
        _id: "ann-reg",
        event: "evt-1",
        author: "u-author",
        title: "Reg only",
        body: "Body",
        priority: "normal",
        isPinned: false,
        visibleTo: "registered",
      },
      "ann-short": {
        _id: "ann-short",
        event: "evt-1",
        author: "u-author",
        title: "Finalists",
        body: "Body",
        priority: "normal",
        isPinned: false,
        visibleTo: "shortlisted",
      },
    };

    t.mock.method(socketModule, "getIO", () => ({
      to: (room) => ({
        except: (excludedRoom) => ({
          emit: (event, payload) => emitted.push({ room, excludedRoom, event, payload }),
        }),
        emit: (event, payload) => emitted.push({ room, excludedRoom: null, event, payload }),
      }),
    }));
  });

  test("PUT without audience change emits announcement_updated only to its room", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/ann-reg`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signToken("u-author")}`,
      },
      body: JSON.stringify({ title: "Updated Title" }),
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.announcement.title, "Updated Title");
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].room, "event_evt-1_registered");
    assert.equal(emitted[0].excludedRoom, null);
    assert.equal(emitted[0].event, "announcement_updated");
    assert.equal(emitted[0].payload.title, "Updated Title");
  });

  test("PUT narrowing audience revokes from oldRoom except newRoom and updates newRoom", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/ann-all`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signToken("u-author")}`,
      },
      body: JSON.stringify({ visibleTo: "shortlisted" }),
    });

    assert.equal(res.status, 200);
    assert.equal(emitted.length, 2);
    assert.deepEqual(emitted[0], {
      room: "event_evt-1_public",
      excludedRoom: "event_evt-1_shortlisted",
      event: "announcement_deleted",
      payload: { _id: "ann-all", event: "evt-1" },
    });
    assert.equal(emitted[1].room, "event_evt-1_shortlisted");
    assert.equal(emitted[1].event, "announcement_updated");
    assert.equal(emitted[1].payload.visibleTo, "shortlisted");
  });

  test("PUT widening audience emits updated payload to the wider room", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/ann-short`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signToken("u-author")}`,
      },
      body: JSON.stringify({ visibleTo: "all" }),
    });

    assert.equal(res.status, 200);
    assert.equal(emitted.length, 2);
    assert.deepEqual(emitted[0], {
      room: "event_evt-1_shortlisted",
      excludedRoom: "event_evt-1_public",
      event: "announcement_deleted",
      payload: { _id: "ann-short", event: "evt-1" },
    });
    assert.equal(emitted[1].room, "event_evt-1_public");
    assert.equal(emitted[1].event, "announcement_updated");
    assert.equal(emitted[1].payload.visibleTo, "all");
  });

  test("DELETE emits announcement_deleted only to the announcement audience room", async () => {
    const res = await fetch(`${baseUrl}/api/announcements/ann-reg`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-author")}` },
    });

    assert.equal(res.status, 200);
    assert.deepEqual(deletedIds, ["ann-reg"]);
    assert.deepEqual(emitted, [
      {
        room: "event_evt-1_registered",
        excludedRoom: null,
        event: "announcement_deleted",
        payload: { _id: "ann-reg", event: "evt-1" },
      },
    ]);
  });

  test("unauthorized PUT/DELETE emit no socket events", async () => {
    const putRes = await fetch(`${baseUrl}/api/announcements/ann-all`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signToken("u-other")}`,
      },
      body: JSON.stringify({ title: "Nope" }),
    });
    const delRes = await fetch(`${baseUrl}/api/announcements/ann-all`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-other")}` },
    });

    assert.equal(putRes.status, 403);
    assert.equal(delRes.status, 403);
    assert.deepEqual(emitted, []);
    assert.deepEqual(deletedIds, []);
  });

  test("socket failure does not fail PUT or DELETE responses", async (t) => {
    t.mock.method(socketModule, "getIO", () => {
      throw new Error("socket unavailable");
    });

    const putRes = await fetch(`${baseUrl}/api/announcements/ann-all`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signToken("u-author")}`,
      },
      body: JSON.stringify({ title: "Still saved" }),
    });
    const delRes = await fetch(`${baseUrl}/api/announcements/ann-all`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${signToken("u-author")}` },
    });

    assert.equal(putRes.status, 200);
    assert.equal(delRes.status, 200);
    assert.deepEqual(deletedIds, ["ann-all"]);
  });
});
