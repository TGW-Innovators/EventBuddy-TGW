const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, beforeEach, describe, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const emailSchedulerRoutes = require("../routes/emailScheduler");
const { errorHandler } = require("../utils/errorHandler");
const { createScheduledEmailDispatcher } = require("../utils/scheduledEmailDispatcher");
const Event = require("../models/Event");
const ScheduledEmail = require("../models/ScheduledEmail");
const User = require("../models/User");

const mongoUri = process.env.TEST_MONGO_URI;
const models = [Event, ScheduledEmail, User];
const inHours = (hours) => new Date(Date.now() + hours * 60 * 60 * 1000);

describe("Editing scheduled emails against MongoDB (#322)", {
  skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server",
}, () => {
  let server;
  let baseUrl;
  let organizer;
  let event;
  const originalSecret = process.env.JWT_SECRET;

  before(async () => {
    process.env.JWT_SECRET ||= "scheduled-email-edit-integration-test-secret";
    await mongoose.connect(mongoUri, {
      dbName: "scheduled_email_edit_test_" + new mongoose.Types.ObjectId().toString(),
    });
    await Promise.all(models.map((model) => model.init()));

    const app = express();
    app.use(express.json());
    app.use("/api/email-scheduler", emailSchedulerRoutes);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = "http://127.0.0.1:" + server.address().port + "/api/email-scheduler";
  });

  beforeEach(async () => {
    await Promise.all(models.map((model) => model.deleteMany({})));
    organizer = await createUser("Organizer", "organizer");
    ({ insertedId: event } = await Event.collection.insertOne({ title: "Edit Hack", organizer }));
  });

  after(async () => {
    try {
      if (server) await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
      if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
      if (originalSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = originalSecret;
    }
  });

  async function createUser(name, role) {
    const { insertedId } = await User.collection.insertOne({
      name,
      email: `${name.toLowerCase()}@example.test`,
      role,
      isVerified: true,
    });
    return insertedId;
  }

  function createEmail(overrides = {}) {
    return ScheduledEmail.create({
      event,
      organizer,
      subject: "Old subject",
      htmlContent: "<p>Old body</p>",
      targetAudience: "custom",
      customRecipients: [{ email: "old@example.test" }],
      scheduledAt: inHours(1),
      ...overrides,
    });
  }

  // Read past Mongoose so that hidden and defaulted fields are compared too.
  function readRecord(id) {
    return ScheduledEmail.collection.findOne({ _id: id });
  }

  async function request(method, path, body, user = organizer) {
    const headers = { "Content-Type": "application/json" };
    if (user) headers.Authorization = "Bearer " + jwt.sign({ id: user.toString() }, process.env.JWT_SECRET);
    const response = await fetch(baseUrl + path, {
      method,
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return { status: response.status, body: await response.json() };
  }

  function editEmail(id, body, user) {
    return request("PUT", "/" + id, body, user);
  }

  test("only the event owner and admins can edit", async () => {
    const admin = await createUser("Admin", "admin");
    const rival = await createUser("Rival", "organizer");
    const participant = await createUser("Participant", "participant");
    // Scheduled by an admin, but the event still belongs to the organizer.
    const email = await createEmail({ organizer: admin });
    const original = await readRecord(email._id);

    for (const [user, status] of [[rival, 403], [participant, 403], [null, 401]]) {
      assert.equal((await editEmail(email._id, { subject: "Hijacked" }, user)).status, status);
    }
    assert.deepEqual(await readRecord(email._id), original);
    assert.equal((await editEmail(new mongoose.Types.ObjectId(), { subject: "Missing" })).status, 404);

    for (const user of [organizer, admin]) {
      const response = await editEmail(email._id, { subject: "Edited by " + user }, user);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.scheduledEmail.subject, "Edited by " + user);
      assert.equal((await readRecord(email._id)).subject, "Edited by " + user);
    }
  });

  test("changes only the editable fields it was sent", async () => {
    const email = await createEmail();
    const { updatedAt: lastUpdate, ...original } = await readRecord(email._id);

    const response = await editEmail(email._id, {
      subject: "  New subject  ",
      status: "sent",
      event: new mongoose.Types.ObjectId(),
      organizer: new mongoose.Types.ObjectId(),
      processingToken: "taken",
      processingLeaseUntil: inHours(1),
      dispatchAttempts: 4,
      deliveryRecipients: [{ email: "forged@example.test", status: "sent" }],
      sentCount: 1,
    });
    const { updatedAt, ...saved } = await readRecord(email._id);

    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(saved, { ...original, subject: "New subject" });
    assert.ok(updatedAt > lastUpdate);

    for (const body of [undefined, {}, { status: "sent" }]) {
      const empty = await editEmail(email._id, body);
      assert.equal(empty.status, 400);
      assert.equal(empty.body.message, "No email changes supplied.");
    }
  });

  test("the audience and its custom list stay consistent", async () => {
    const email = await createEmail();
    for (const [body, status, audience, addresses] of [
      [{ customRecipients: [{ email: " New@Example.test " }] }, 200, "custom", ["new@example.test"]],
      [{ customRecipients: [] }, 400, "custom", ["new@example.test"]],
      [{ targetAudience: "" }, 400, "custom", ["new@example.test"]],
      [{ targetAudience: null }, 400, "custom", ["new@example.test"]],
      [{ targetAudience: "shortlisted" }, 200, "shortlisted", []],
      [{ targetAudience: "custom" }, 400, "shortlisted", []],
      [{ customRecipients: [{ email: "unused@example.test" }] }, 200, "shortlisted", []],
      [{ targetAudience: "custom", customRecipients: [{ email: "back@example.test" }] }, 200, "custom", ["back@example.test"]],
    ]) {
      const label = JSON.stringify(body);
      const response = await editEmail(email._id, body);
      const saved = await readRecord(email._id);
      assert.equal(response.status, status, label);
      assert.equal(saved.targetAudience, audience, label);
      assert.deepEqual(saved.customRecipients.map((recipient) => recipient.email), addresses, label);
    }
  });

  test("a custom list lands with its audience even if another edit changed the audience meanwhile", async (t) => {
    const email = await createEmail();
    const findEvent = Event.findById.bind(Event);
    t.mock.method(Event, "findById", async (...args) => {
      await ScheduledEmail.collection.updateOne(
        { _id: email._id },
        { $set: { targetAudience: "all_registered", customRecipients: [] } }
      );
      return findEvent(...args);
    });

    const response = await editEmail(email._id, { customRecipients: [{ email: "new@example.test" }] });

    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.scheduledEmail.targetAudience, "custom");
    assert.deepEqual(
      response.body.scheduledEmail.customRecipients.map((recipient) => recipient.email),
      ["new@example.test"]
    );
  });

  test("refuses whatever creating an email refuses, with the same answer", async () => {
    const email = await createEmail();
    const original = await readRecord(email._id);
    const valid = { subject: "Subject", htmlContent: "<p>Body</p>", scheduledAt: inHours(1) };

    for (const invalid of [
      { subject: "" },
      { subject: "   " },
      { subject: { text: "Subject" } },
      { htmlContent: null },
      { htmlContent: ["<p>Body</p>"] },
      { targetAudience: "everyone" },
      { targetAudience: ["custom"] },
      { targetAudience: "custom", customRecipients: [] },
      { targetAudience: "custom", customRecipients: "new@example.test" },
      { targetAudience: "custom", customRecipients: {} },
      { targetAudience: "custom", customRecipients: { email: "new@example.test" } },
      { targetAudience: "custom", customRecipients: [{ email: { address: "new@example.test" } }] },
      { scheduledAt: "" },
      { scheduledAt: "tomorrow" },
    ]) {
      const label = JSON.stringify(invalid);
      const created = await request("POST", "/event/" + event, { ...valid, ...invalid });
      assert.equal(created.status, 400, label);
      assert.deepEqual(await editEmail(email._id, invalid), created, label);
    }
    assert.deepEqual(await readRecord(email._id), original);
  });

  test("a new time must be in the future, but an overdue email can still be corrected", async () => {
    const overdue = inHours(-1);
    const email = await createEmail({ scheduledAt: overdue });

    const past = await editEmail(email._id, { subject: "New subject", scheduledAt: inHours(-0.5) });
    assert.equal(past.status, 400);
    assert.equal(past.body.message, "Scheduled date must be in the future.");
    assert.equal((await readRecord(email._id)).subject, "Old subject");

    assert.equal((await editEmail(email._id, { subject: "New subject" })).status, 200);
    assert.deepEqual((await readRecord(email._id)).scheduledAt, overdue);

    const later = inHours(2);
    assert.equal((await editEmail(email._id, { scheduledAt: later })).status, 200);
    assert.deepEqual((await readRecord(email._id)).scheduledAt, later);
  });

  test("records that were claimed, sent or cancelled keep their content and history", async () => {
    const history = {
      dispatchAttempts: 1,
      sentAt: inHours(-1),
      sentCount: 1,
      failedCount: 1,
      deliveryRecipients: [
        { email: "alice@example.test", status: "sent", attempts: 1, sentAt: inHours(-1) },
        { email: "bob@example.test", status: "failed", attempts: 1, nextAttemptAt: inHours(1) },
      ],
    };
    const processing = "This email is already being processed and can no longer be edited.";
    for (const [state, message] of [
      [{ status: "sending", processingToken: "worker", processingLeaseUntil: inHours(1) }, processing],
      [{ status: "sending", processingToken: "crashed", processingLeaseUntil: inHours(-1), ...history }, processing],
      [{ status: "scheduled", processingToken: "worker", processingLeaseUntil: inHours(1) }, processing],
      [{ status: "sent", ...history }, "Cannot edit an email with status 'sent'."],
      [{ status: "failed", nextAttemptAt: inHours(1), ...history }, "Cannot edit an email with status 'failed'."],
      [{ status: "no_recipients", dispatchAttempts: 1 }, "Cannot edit an email with status 'no_recipients'."],
      [{ status: "cancelled" }, "Cannot edit an email with status 'cancelled'."],
    ]) {
      const email = await createEmail(state);
      const original = await readRecord(email._id);
      const response = await editEmail(email._id, {
        subject: "New subject",
        htmlContent: "<p>New body</p>",
        targetAudience: "all_registered",
        scheduledAt: inHours(3),
      });
      assert.deepEqual(response, { status: 409, body: { success: false, message } });
      assert.deepEqual(await readRecord(email._id), original);
    }
  });

  test("an edited email can still be cancelled, and then no longer edited", async () => {
    const email = await createEmail();
    assert.equal((await editEmail(email._id, { subject: "New subject" })).status, 200);
    assert.equal((await request("PUT", `/${email._id}/cancel`)).status, 200);
    assert.equal((await editEmail(email._id, { subject: "Too late" })).status, 409);

    const saved = await readRecord(email._id);
    assert.equal(saved.status, "cancelled");
    assert.equal(saved.subject, "New subject");
  });

  test("a racing claim and edit never mix old and new content", { timeout: 60000 }, async (t) => {
    const original = { to: "old@example.test", subject: "Old subject", html: "<p>Old body</p>", text: "Old body" };
    const corrected = { to: "new@example.test", subject: "New subject", html: "<p>New body</p>", text: "New body" };
    const emails = await Promise.all(
      Array.from({ length: 40 }, () => createEmail({ scheduledAt: inHours(-1) }))
    );

    // Hold the first write on each record until its rival arrives, then issue both
    // together. Alternating the order lets either side win.
    const findOneAndUpdate = ScheduledEmail.findOneAndUpdate.bind(ScheduledEmail);
    const held = new Map();
    let races = 0;
    t.mock.method(ScheduledEmail, "findOneAndUpdate", (...args) => new Promise((resolve, reject) => {
      const write = () => findOneAndUpdate(...args).then(resolve, reject);
      const id = String(args[0]._id);
      if (!held.has(id)) {
        held.set(id, write);
        return;
      }
      races += 1;
      const rivals = [held.get(id), write];
      if (races % 2) rivals.reverse();
      rivals.forEach((run) => run());
    }));

    const statuses = await Promise.all(emails.map(async ({ _id }) => {
      const delivered = [];
      const worker = createScheduledEmailDispatcher({
        sendMail: async (message) => delivered.push(message),
      });
      const [response, dispatch] = await Promise.all([
        editEmail(_id, {
          subject: corrected.subject,
          htmlContent: corrected.html,
          customRecipients: [{ email: corrected.to }],
        }),
        worker.dispatchScheduledEmail(_id, { source: "cron" }),
      ]);
      const saved = await readRecord(_id);

      assert.ok([200, 409].includes(response.status), JSON.stringify(response.body));
      assert.equal(dispatch.claimed, true);
      const expected = response.status === 200 ? corrected : original;
      assert.deepEqual(delivered, [{ ...expected, allowUnsubscribe: true }]);
      assert.equal(saved.status, "sent");
      assert.equal(saved.subject, expected.subject);
      assert.equal(saved.htmlContent, expected.html);
      assert.deepEqual(saved.customRecipients.map((recipient) => recipient.email), [expected.to]);
      assert.deepEqual(saved.deliveryRecipients.map((recipient) => recipient.email), [expected.to]);
      return response.status;
    }));

    assert.equal(races, emails.length);
    assert.ok(statuses.includes(200), "the edit never won a race");
    assert.ok(statuses.includes(409), "the claim never won a race");
  });
});
