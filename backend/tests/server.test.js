const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");
const express = require("express");
const app = require("../server");
const { configureMongoSanitization } = require("../middlewares/mongoSanitization");

async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
  }));
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

test("the assembled backend serves liveness and JSON 404 responses", async (t) => {
  const baseUrl = await listen(t, app);
  const health = await fetch(`${baseUrl}/api/health?source=smoke-test`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.success, true);
  assert.equal(healthBody.status, "alive");

  for (const path of ["/", "/api/not-a-route"]) {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 404);
    assert.match(response.headers.get("content-type"), /^application\/json\b/);
    const body = await response.json();
    assert.equal(body.success, false);
    assert.equal(body.message, `Cannot find endpoint ${path} on this server.`);
  }
});

test("sanitization keeps ordinary inputs and runs on every query read", async (t) => {
  const testApp = express();
  testApp.use(express.json());
  configureMongoSanitization(testApp);
  testApp.post("/example/:id", (req, res) => {
    res.json({
      firstQuery: req.query,
      secondQuery: req.query,
      body: req.body,
      id: req.params.id,
      label: req.get("x-test-label"),
      dottedHeaderRemoved: req.get("x.test.label") === undefined,
    });
  });

  const baseUrl = await listen(t, testApp);
  const query = new URLSearchParams([
    ["label", "Example Inc."],
    ["label", "Sample Co."],
    ["extra.label", "not a field in this example"],
  ]);
  const response = await fetch(`${baseUrl}/example/example-1?${query}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-test-label": "Example Inc.",
      "x.test.label": "not a field in this example",
    },
    body: JSON.stringify({ title: "Example Inc.", nested: [{ "extra.label": "unused", label: "keep" }] }),
  });
  assert.equal(response.status, 200);
  const values = await response.json();
  assert.deepEqual(values, {
    firstQuery: { label: ["Example Inc.", "Sample Co."] },
    secondQuery: { label: ["Example Inc.", "Sample Co."] },
    body: { title: "Example Inc.", nested: [{ label: "keep" }] },
    id: "example-1",
    label: "Example Inc.",
    dottedHeaderRemoved: true,
  });
});
