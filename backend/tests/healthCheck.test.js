const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  evaluateReadiness,
  livenessHandler,
  createReadinessHandler,
} = require("../utils/healthCheck");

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

describe("Health & Readiness Checks", () => {
  it("livenessHandler returns HTTP 200 with online status", () => {
    const res = createMockRes();
    livenessHandler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, "alive");
  });

  it("readiness returns HTTP 200 when database is connected and ping succeeds", async () => {
    const mockConn = {
      readyState: 1,
      db: { admin: () => ({ ping: async () => ({ ok: 1 }) }) },
    };
    const handler = createReadinessHandler(mockConn);
    const res = createMockRes();
    await handler({}, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, "ready");
    assert.equal(res.body.dependencies.database, "connected");
  });

  it("readiness returns HTTP 503 when database is disconnected", async () => {
    const mockConn = { readyState: 0 };
    const res = createMockRes();
    await createReadinessHandler(mockConn)({}, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.success, false);
    assert.equal(res.body.status, "not_ready");
    assert.equal(res.body.dependencies.database, "disconnected");
  });

  it("readiness returns HTTP 503 when ping fails on connected socket", async () => {
    const mockConn = {
      readyState: 1,
      db: { admin: () => ({ ping: async () => { throw new Error("mongodb://user:secret@host/db failed"); } }) },
    };
    const result = await evaluateReadiness(mockConn);

    assert.equal(result.statusCode, 503);
    assert.equal(result.ready, false);
    assert.equal(result.payload.dependencies.database, "unreachable");
    assert.equal(JSON.stringify(result.payload).includes("secret"), false);
  });

  it("readiness recovers from disconnected (503) to connected (200)", async () => {
    const conn = {
      readyState: 0,
      db: { admin: () => ({ ping: async () => ({ ok: 1 }) }) },
    };

    const downResult = await evaluateReadiness(conn);
    assert.equal(downResult.statusCode, 503);

    conn.readyState = 2; // connecting
    const connectingResult = await evaluateReadiness(conn);
    assert.equal(connectingResult.statusCode, 503);
    assert.equal(connectingResult.payload.dependencies.database, "connecting");

    conn.readyState = 1; // recovered
    const upResult = await evaluateReadiness(conn);
    assert.equal(upResult.statusCode, 200);
    assert.equal(upResult.ready, true);
  });
});
