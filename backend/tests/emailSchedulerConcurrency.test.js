const test = require("node:test");
const assert = require("node:assert/strict");
const { createScheduledEmailDispatcher } = require("../utils/scheduledEmailDispatcher");

function clone(value) {
  return structuredClone(value);
}

function createInMemoryModel(initialEmail) {
  let email = clone(initialEmail);

  function matchesEligibleState(branch, now) {
    if (email.status !== branch.status) return false;

    if (branch.status === "scheduled" && branch.scheduledAt) {
      return email.scheduledAt <= branch.scheduledAt.$lte;
    }

    if (branch.status === "sending") {
      const lease = email.processingLeaseUntil;
      return !lease || lease <= now;
    }

    return true;
  }

  return {
    async findOneAndUpdate(filter, update) {
      const now = (filter.$or || [])
        .flatMap((branch) => branch.$or || [])
        .find((item) => item.processingLeaseUntil && item.processingLeaseUntil.$lte);
      const claimTime = now ? now.processingLeaseUntil.$lte : new Date();

      const matchesFilter = filter.$or
        ? filter.$or.some((branch) => matchesEligibleState(branch, claimTime))
        : Object.entries(filter).every(([key, value]) => key === "_id"
          ? String(value) === String(email._id)
          : email[key] === value);

      if (String(filter._id) !== String(email._id) || !matchesFilter) {
        return null;
      }

      Object.assign(email, clone(update.$set));
      for (const [key, value] of Object.entries(update.$inc || {})) {
        email[key] = (email[key] || 0) + value;
      }
      return clone(email);
    },

    async updateOne(filter, update, options = {}) {
      if (
        String(filter._id) !== String(email._id) ||
        email.status !== filter.status ||
        email.processingToken !== filter.processingToken
      ) {
        return { matchedCount: 0, modifiedCount: 0 };
      }

      const recipientFilter = options.arrayFilters && options.arrayFilters[0]
        ? options.arrayFilters[0]["recipient.email"]
        : null;

      for (const [key, value] of Object.entries(update.$set || {})) {
        const prefix = "deliveryRecipients.$[recipient].";
        if (key.startsWith(prefix)) {
          const recipient = email.deliveryRecipients.find((item) => item.email === recipientFilter);
          if (!recipient) return { matchedCount: 0, modifiedCount: 0 };
          recipient[key.slice(prefix.length)] = clone(value);
        } else {
          email[key] = clone(value);
        }
      }

      return { matchedCount: 1, modifiedCount: 1 };
    },

    async findById(id) {
      return String(id) === String(email._id) ? clone(email) : null;
    },

    snapshot() {
      return clone(email);
    },
  };
}

function scheduledEmail(overrides = {}) {
  return {
    _id: "scheduled-email-1",
    status: "scheduled",
    scheduledAt: new Date("2025-01-01T00:00:00.000Z"),
    processingToken: null,
    processingStartedAt: null,
    processingLeaseUntil: null,
    dispatchAttempts: 0,
    subject: "Event reminder",
    htmlContent: "<p>Remember the event</p>",
    deliveryRecipients: [],
    sentCount: 0,
    failedCount: 0,
    errorLog: "",
    ...overrides,
  };
}

const recipients = [
  { email: "alice@example.com", name: "Alice" },
  { email: "bob@example.com", name: "Bob" },
];

test("manual Send Now and cron overlap can only acquire one processing claim", async () => {
  const model = createInMemoryModel(scheduledEmail());
  let sendCount = 0;
  let notifyStarted;
  const started = new Promise((resolve) => {
    notifyStarted = resolve;
  });
  let releaseSend;
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve;
  });

  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => recipients,
    sendMail: async () => {
      sendCount += 1;
      notifyStarted();
      await sendGate;
    },
    heartbeatIntervalMs: 60_000,
  });

  const manualDispatch = dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });
  await started;

  const cronDispatch = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "cron",
  });

  assert.equal(cronDispatch.claimed, false);
  assert.equal(cronDispatch.status, "sending");
  assert.equal(sendCount, 1);

  releaseSend();
  const manualResult = await manualDispatch;

  assert.equal(manualResult.completed, true);
  assert.equal(manualResult.scheduledEmail.status, "sent");
  assert.equal(manualResult.scheduledEmail.sentCount, 2);
  assert.equal(manualResult.scheduledEmail.failedCount, 0);
  assert.equal(sendCount, 2);
});

test("cron recovers an expired lease and skips recipients already recorded as sent", async () => {
  const model = createInMemoryModel(scheduledEmail({
    status: "sending",
    processingToken: "abandoned-worker-token",
    processingStartedAt: new Date("2025-01-01T00:00:00.000Z"),
    processingLeaseUntil: new Date("2025-01-01T00:01:00.000Z"),
    dispatchAttempts: 1,
    deliveryRecipients: [
      { email: "alice@example.com", name: "Alice", status: "sent", lastError: "", sentAt: new Date() },
      { email: "bob@example.com", name: "Bob", status: "pending", lastError: "", sentAt: null },
    ],
    sentCount: 1,
    failedCount: 0,
  }));
  const delivered = [];

  const dispatcher = createScheduledEmailDispatcher({
    model,
    sendMail: async ({ to }) => delivered.push(to),
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "cron",
    now: new Date("2025-01-01T00:10:00.000Z"),
  });

  assert.equal(result.claimed, true);
  assert.equal(result.completed, true);
  assert.deepEqual(delivered, ["bob@example.com"]);
  assert.equal(result.scheduledEmail.status, "sent");
  assert.equal(result.scheduledEmail.sentCount, 2);
  assert.equal(result.scheduledEmail.failedCount, 0);
  assert.equal(result.scheduledEmail.processingToken, null);
  assert.equal(result.scheduledEmail.processingLeaseUntil, null);
});

test("manual retry sends only failed recipients and preserves successful deliveries", async () => {
  const model = createInMemoryModel(scheduledEmail({
    status: "failed",
    deliveryRecipients: [
      { email: "alice@example.com", name: "Alice", status: "sent", lastError: "", sentAt: new Date() },
      { email: "bob@example.com", name: "Bob", status: "failed", lastError: "SMTP unavailable", sentAt: null },
    ],
    sentCount: 1,
    failedCount: 1,
  }));
  const delivered = [];

  const dispatcher = createScheduledEmailDispatcher({
    model,
    sendMail: async ({ to }) => delivered.push(to),
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });

  assert.deepEqual(delivered, ["bob@example.com"]);
  assert.equal(result.scheduledEmail.status, "sent");
  assert.equal(result.scheduledEmail.sentCount, 2);
  assert.equal(result.scheduledEmail.failedCount, 0);
});

test("cron cannot claim an email before its scheduled time", async () => {
  const model = createInMemoryModel(scheduledEmail({
    scheduledAt: new Date("2035-01-01T00:00:00.000Z"),
  }));
  let sendCount = 0;

  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => recipients,
    sendMail: async () => {
      sendCount += 1;
    },
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "cron",
    now: new Date("2034-12-31T23:59:00.000Z"),
  });

  assert.equal(result.claimed, false);
  assert.equal(result.status, "scheduled");
  assert.equal(sendCount, 0);
  assert.equal(model.snapshot().dispatchAttempts, 0);
});

test("duplicate recipient addresses are normalized and delivered once", async () => {
  const model = createInMemoryModel(scheduledEmail());
  const delivered = [];

  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => [
      { email: "Alice@example.com", name: "Alice" },
      { email: "alice@example.com", name: "Alice duplicate" },
    ],
    sendMail: async ({ to }) => delivered.push(to),
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });

  assert.deepEqual(delivered, ["alice@example.com"]);
  assert.equal(result.scheduledEmail.sentCount, 1);
  assert.equal(result.scheduledEmail.status, "sent");
});


test("failed recipient delivery is counted and error logs do not expose addresses", async () => {
  const model = createInMemoryModel(scheduledEmail());
  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => [
      { email: "private.person@example.com", name: "Private Person" },
    ],
    sendMail: async () => {
      throw new Error("SMTP unavailable");
    },
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });

  assert.equal(result.scheduledEmail.status, "failed");
  assert.equal(result.scheduledEmail.sentCount, 0);
  assert.equal(result.scheduledEmail.failedCount, 1);
  assert.match(result.scheduledEmail.errorLog, /Recipient #1: SMTP unavailable/);
  assert.ok(!result.scheduledEmail.errorLog.includes("private.person@example.com"));
});


test("atomic cancellation wins over a later manual dispatch", async () => {
  const model = createInMemoryModel(scheduledEmail());
  let sendCount = 0;
  const dispatcher = createScheduledEmailDispatcher({
    model,
    sendMail: async () => {
      sendCount += 1;
    },
  });

  const cancellation = await dispatcher.cancelScheduledEmail("scheduled-email-1");
  const dispatch = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });

  assert.equal(cancellation.cancelled, true);
  assert.equal(cancellation.status, "cancelled");
  assert.equal(dispatch.claimed, false);
  assert.equal(dispatch.status, "cancelled");
  assert.equal(sendCount, 0);
});

test("cancellation cannot change an email after a dispatcher has claimed it", async () => {
  const model = createInMemoryModel(scheduledEmail());
  let notifyStarted;
  const started = new Promise((resolve) => {
    notifyStarted = resolve;
  });
  let releaseSend;
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve;
  });
  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => [recipients[0]],
    sendMail: async () => {
      notifyStarted();
      await sendGate;
    },
    heartbeatIntervalMs: 60_000,
  });

  const dispatchPromise = dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });
  await started;

  const cancellation = await dispatcher.cancelScheduledEmail("scheduled-email-1");
  assert.equal(cancellation.cancelled, false);
  assert.equal(cancellation.status, "sending");

  releaseSend();
  const result = await dispatchPromise;
  assert.equal(result.scheduledEmail.status, "sent");
});


test("dispatcher sends the authored HTML without unsafe regex text conversion", async () => {
  const model = createInMemoryModel(scheduledEmail({
    htmlContent: "<p>Hello <strong>there</strong></p>",
  }));
  let payload;
  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => [recipients[0]],
    sendMail: async (message) => {
      payload = message;
    },
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });

  assert.equal(result.scheduledEmail.status, "sent");
  assert.equal(payload.html, "<p>Hello <strong>there</strong></p>");
  assert.equal(Object.hasOwn(payload, "text"), false);
});

test("empty audience ends as no_recipients instead of a successful send", async () => {
  const model = createInMemoryModel(scheduledEmail());
  let sendCount = 0;
  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => [],
    sendMail: async () => {
      sendCount += 1;
    },
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });

  assert.equal(sendCount, 0);
  assert.equal(result.claimed, true);
  assert.equal(result.noRecipients, true);
  assert.equal(result.scheduledEmail.status, "no_recipients");
  assert.equal(result.scheduledEmail.sentAt, null);
  assert.equal(result.scheduledEmail.sentCount, 0);
  assert.equal(result.scheduledEmail.failedCount, 0);
  assert.match(result.scheduledEmail.errorLog, /No recipients found/);
  assert.equal(result.scheduledEmail.processingToken, null);
});

test("custom list that resolves to no valid recipients is not marked sent", async () => {
  const model = createInMemoryModel(scheduledEmail({
    targetAudience: "custom",
    customRecipients: [{ email: "  ", name: "Blank" }],
  }));
  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => [{ email: "  ", name: "Blank" }],
    sendMail: async () => {
      throw new Error("sendMail must not run with zero recipients");
    },
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "cron",
  });

  assert.equal(result.scheduledEmail.status, "no_recipients");
  assert.equal(result.scheduledEmail.sentCount, 0);
});

test("manual Send Now can retry a no_recipients email once recipients exist", async () => {
  const model = createInMemoryModel(scheduledEmail({
    status: "no_recipients",
    errorLog: "No recipients found for the selected audience.",
  }));
  const delivered = [];
  const dispatcher = createScheduledEmailDispatcher({
    model,
    resolveRecipients: async () => [recipients[0]],
    sendMail: async ({ to }) => delivered.push(to),
    heartbeatIntervalMs: 60_000,
  });

  const result = await dispatcher.dispatchScheduledEmail("scheduled-email-1", {
    source: "manual",
  });

  assert.deepEqual(delivered, ["alice@example.com"]);
  assert.equal(result.scheduledEmail.status, "sent");
  assert.equal(result.scheduledEmail.sentCount, 1);
});

test("ScheduledEmail schema allows the no_recipients terminal status", () => {
  const ScheduledEmail = require("../models/ScheduledEmail");
  assert.ok(
    ScheduledEmail.schema.path("status").enumValues.includes("no_recipients")
  );
});
