const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { AppError, errorHandler } = require("../utils/errorHandler");

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function run(err) {
  const res = createMockRes();
  errorHandler(err, {}, res, () => {});
  return res;
}

const Thing = new mongoose.Schema({
  name: { type: String, required: [true, "Name is required."] },
  status: { type: String, enum: ["open", "closed"] },
  count: { type: Number, min: 0, max: 10 },
  title: { type: String, maxlength: 5 },
  members: [{ email: { type: String, required: [true, "Email is required."] } }],
});
const ThingModel = mongoose.model("ErrorHandlerTestThing", Thing);

describe("errorHandler in production", () => {
  let prevEnv;
  let prevConsoleError;
  beforeEach(() => {
    prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    prevConsoleError = console.error;
    console.error = () => {};
  });
  afterEach(() => {
    process.env.NODE_ENV = prevEnv;
    console.error = prevConsoleError;
  });

  it("maps CastError to 400", () => {
    const err = new mongoose.Error.CastError("ObjectId", "not-an-id", "_id");
    const res = run(err);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { success: false, message: "Invalid _id." });
  });

  it("maps ValidationError to 400 with sanitized field errors", async () => {
    const err = await new ThingModel({ status: "bogus", count: "abc", members: [{ email: "a@b.co" }, {}] }).validate().catch((e) => e);
    assert.equal(err.name, "ValidationError");

    const res = run(err);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.message, res.body.errors.map((e) => e.message).join(" "));
    assert.equal(res.body.stack, undefined);

    const byField = Object.fromEntries(res.body.errors.map((e) => [e.field, e.message]));
    assert.deepEqual(Object.keys(byField).sort(), ["count", "members.1.email", "name", "status"]);
    assert.equal(byField.name, "Name is required.");
    assert.equal(byField.status, "status must be one of: open, closed.");
    assert.equal(byField.count, "Invalid count.");
    assert.equal(byField["members.1.email"], "Email is required.");
    for (const e of res.body.errors) {
      assert.deepEqual(Object.keys(e).sort(), ["field", "message"]);
    }
  });

  it("never echoes submitted values in validation messages", async () => {
    const secret = "SECRET-VALUE-123";
    const cases = [{ status: secret }, { count: -987654 }, { count: 987654 }, { title: secret }, { count: secret }];
    for (const input of cases) {
      const err = await new ThingModel({ name: "x", ...input }).validate().catch((e) => e);
      assert.equal(err.name, "ValidationError");
      const body = JSON.stringify(run(err).body);
      assert.ok(!body.includes(String(Object.values(input)[0])), `leaked value in ${body}`);
    }
    const err = await new ThingModel({ name: "x", count: -1, title: "toolong" }).validate().catch((e) => e);
    const byField = Object.fromEntries(run(err).body.errors.map((e) => [e.field, e.message]));
    assert.equal(byField.count, "count must be at least 0.");
    assert.equal(byField.title, "title must be at most 5 characters.");
  });

  it("keeps AppError status and message", () => {
    const res = run(new AppError("Event not found.", 404));
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { success: false, message: "Event not found." });
  });

  it("returns a generic 500 for unknown errors", () => {
    const res = run(new Error("db connection string leaked"));
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      success: false,
      message: "Something went wrong on our end. Please try again later.",
    });
  });
});
