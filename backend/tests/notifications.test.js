const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const Notification = require("../models/Notification");
const notificationsRouter = require("../routes/notifications");
const { createNotification } = require("../utils/notificationService");

const listHandler = notificationsRouter.stack.find(
  ({ route }) => route?.path === "/" && route.methods.get
).route.stack.at(-1).handle;
const markReadHandler = notificationsRouter.stack.find(
  ({ route }) => route?.path === "/mark-read" && route.methods.post
).route.stack.at(-1).handle;

function response() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
}

describe("Notification API isolation and pagination", () => {
  test("list is scoped to the authenticated recipient and returns unread count", async (t) => {
    const count = t.mock.method(Notification, "countDocuments", async (filter) => {
      if (filter.readAt === null) return 2;
      return 5;
    });
    const builder = {
      sort: t.mock.fn(() => builder),
      skip: t.mock.fn(() => builder),
      limit: t.mock.fn(() => builder),
      lean: t.mock.fn(async () => [{ _id: "n1", recipient: "user-1" }]),
    };
    const find = t.mock.method(Notification, "find", () => builder);
    const res = response();
    await listHandler(
      { user: { _id: "user-1" }, query: { page: "2", limit: "2" } },
      res,
      (error) => { throw error; }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.unreadCount, 2);
    assert.equal(res.body.totalCount, 5);
    assert.deepEqual(find.mock.calls[0].arguments[0], { recipient: "user-1" });
    assert.deepEqual(builder.skip.mock.calls[0].arguments, [2]);
    assert.deepEqual(builder.limit.mock.calls[0].arguments, [2]);
    assert.equal(count.mock.callCount(), 2);
  });

  test("mark-read update cannot target another user's notifications", async (t) => {
    const update = t.mock.method(Notification, "updateMany", async (filter) => {
      assert.deepEqual(filter.recipient, "user-1");
      assert.deepEqual(filter._id, { $in: ["n1"] });
      return { modifiedCount: 1 };
    });
    const res = response();
    await markReadHandler(
      { user: { _id: "user-1" }, body: { ids: ["n1"] } },
      res,
      (error) => { throw error; }
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.modifiedCount, 1);
    assert.equal(update.mock.callCount(), 1);
  });
});

describe("Notification deduplication", () => {
  test("repeated workflow trigger returns the existing notification", async (t) => {
    const duplicate = Object.assign(new Error("duplicate"), { code: 11000 });
    t.mock.method(Notification, "create", async () => {
      throw duplicate;
    });
    const existing = { _id: "n1", type: "round_updated", text: "Round updated" };
    const findOne = t.mock.method(Notification, "findOne", () => ({
      lean: async () => existing,
    }));

    const result = await createNotification({
      recipient: "user-1",
      type: "round_updated",
      text: "Round updated",
      resource: { kind: "round", id: "round-1" },
      dedupeKey: "round:round-1:updated:timestamp",
    });

    assert.equal(result, existing);
    assert.equal(findOne.mock.callCount(), 1);
  });
});
