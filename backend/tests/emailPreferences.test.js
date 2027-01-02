const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createHmac } = require("node:crypto");
const test = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");
const mongoose = require("mongoose");
const EmailOptOut = require("../models/EmailOptOut");
const router = require("../routes/emailPreferences");
const { sendMailHelper } = require("../utils/emailService");
const { addressDigest, createUnsubscribeUrl } = require("../utils/emailSubscriptions");

test("unsubscribe links are verified and opt-outs stop optional mail only", async (t) => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "unsubscribe-test-secret";
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });

  const optedOut = new Set();
  t.mock.method(EmailOptOut, "exists", async ({ _id }) => optedOut.has(_id));
  t.mock.method(EmailOptOut, "updateOne", async ({ _id }, update, options) => {
    assert.ok(update.$setOnInsert.unsubscribedAt instanceof Date);
    assert.equal(options.upsert, true);
    if (optedOut.has(_id)) return { upsertedCount: 0 };
    optedOut.add(_id);
    return { upsertedCount: 1 };
  });
  const sent = [];
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (message) => { sent.push(message); },
  }));

  const app = express();
  app.use(express.json());
  app.use("/api/email-preferences", router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/email-preferences/unsubscribe`;
  const submit = async (token) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return [response.status, (await response.json()).status];
  };

  const mail = { to: "member@example.test", subject: "Update", html: "<p>News</p>", text: "News" };
  await sendMailHelper({ ...mail, allowUnsubscribe: true });
  const url = sent[0].headers["List-Unsubscribe"].slice(1, -1);
  assert.equal(new URL(url).pathname, "/unsubscribe");
  assert.ok(sent[0].html.includes(`href="${url}"`));
  assert.ok(sent[0].text.includes(url));
  assert.ok(!url.includes(mail.to));
  const token = new URL(url).searchParams.get("token");
  const digest = addressDigest(mail.to);

  const loginToken = jwt.sign({ id: "user-id" }, process.env.JWT_SECRET);
  const audience = "eventbuddy:email-unsubscribe";
  const key = createHmac("sha256", process.env.JWT_SECRET).update(audience).digest();
  const expired = jwt.sign({}, key, { audience, subject: digest, expiresIn: -1 });
  assert.throws(() => jwt.verify(token, process.env.JWT_SECRET), /invalid signature/);
  assert.deepEqual(await submit(mail.to), [400, "invalid"]);
  assert.deepEqual(await submit(loginToken), [400, "invalid"]);
  assert.deepEqual(await submit(expired), [410, "expired"]);
  assert.deepEqual(await submit(jwt.sign({}, key, { audience, subject: digest })), [400, "invalid"]);
  assert.equal(optedOut.size, 0);

  assert.deepEqual(await submit(token), [200, "unsubscribed"]);
  const repeated = new URL(createUnsubscribeUrl(addressDigest(" MEMBER@example.test "))).searchParams.get("token");
  assert.deepEqual(await submit(repeated), [200, "already_unsubscribed"]);
  assert.deepEqual(await sendMailHelper({ ...mail, to: "MEMBER@example.test", allowUnsubscribe: true }), { skipped: true });
  assert.equal(sent.length, 1);

  await sendMailHelper({ ...mail, subject: "Login code" });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].headers["List-Unsubscribe"], undefined);
  assert.equal(sent[1].html, mail.html);
});

test("simultaneous unsubscribe requests persist one preference in MongoDB", {
  skip: !process.env.TEST_MONGO_URI && "Set TEST_MONGO_URI to a test MongoDB server",
}, async (t) => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET ||= "unsubscribe-integration-test-key";
  let server;

  t.after(async () => {
    try {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
      if (previous === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previous;
    }
  });

  await mongoose.connect(process.env.TEST_MONGO_URI, {
    dbName: `email_preferences_test_${new mongoose.Types.ObjectId()}`,
  });
  await EmailOptOut.init();
  const app = express();
  app.use(express.json());
  app.use("/api/email-preferences", router);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}/api/email-preferences/unsubscribe`;
  const digest = addressDigest("member@example.test");
  const token = new URL(createUnsubscribeUrl(digest)).searchParams.get("token");
  const responses = await Promise.all(Array.from({ length: 2 }, () => fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  })));
  assert.ok(responses.every((response) => response.ok));
  const results = await Promise.all(responses.map((response) => response.json()));
  assert.deepEqual(results.map(({ status }) => status).sort(), ["already_unsubscribed", "unsubscribed"]);
  assert.equal(await EmailOptOut.countDocuments(), 1);
  const preference = await EmailOptOut.findById(digest);
  assert.ok(preference?.unsubscribedAt instanceof Date);
});
