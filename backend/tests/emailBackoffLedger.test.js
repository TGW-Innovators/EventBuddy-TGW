const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  createScheduledEmailDispatcher,
  isPermanentBounceError,
  computeEmailRetryDelayMs,
} = require("../utils/scheduledEmailDispatcher");

function createLedgerModel(initialDoc) {
  const doc = { ...initialDoc };

  function matches(filter) {
    if (filter._id && String(doc._id) !== String(filter._id)) return false;
    if (filter.$or) {
      return filter.$or.some((clause) => matchesClause(clause));
    }
    return matchesClause(filter);
  }

  function matchesClause(clause) {
    for (const [k, v] of Object.entries(clause)) {
      if (k === "_id") {
        if (String(doc._id) !== String(v)) return false;
      } else if (k === "$or") {
        if (!v.some((sub) => matchesClause(sub))) return false;
      } else if (v && typeof v === "object" && !(v instanceof Date)) {
        if (v.$lte !== undefined) {
          if (doc[k] == null || new Date(doc[k]) > new Date(v.$lte)) return false;
        }
      } else if (doc[k] !== v) {
        return false;
      }
    }
    return true;
  }

  function applyUpdate(update, options = {}) {
    for (const [k, v] of Object.entries(update.$set || {})) {
      if (k.startsWith("deliveryRecipients.$[recipient].")) {
        const field = k.replace("deliveryRecipients.$[recipient].", "");
        const targetEmail = options.arrayFilters?.[0]?.["recipient.email"];
        const target = doc.deliveryRecipients.find((r) => r.email === targetEmail);
        if (target) target[field] = v;
      } else {
        doc[k] = v;
      }
    }
    for (const [k, inc] of Object.entries(update.$inc || {})) {
      doc[k] = (doc[k] || 0) + inc;
    }
  }

  return {
    doc,
    async findById() {
      return doc;
    },
    async findOneAndUpdate(filter, update) {
      if (!matches(filter)) return null;
      applyUpdate(update);
      return { ...doc, deliveryRecipients: doc.deliveryRecipients.map((r) => ({ ...r })) };
    },
    async updateOne(filter, update, options) {
      if (!matches(filter)) return { matchedCount: 0 };
      applyUpdate(update, options);
      return { matchedCount: 1 };
    },
  };
}

describe("ScheduledEmail exponential backoff and delivery ledger", () => {
  test("classifies permanent SMTP bounce errors vs transient errors", () => {
    const bounce = new Error("550 5.1.1 User unknown");
    bounce.responseCode = 550;
    assert.equal(isPermanentBounceError(bounce), true);
    assert.equal(isPermanentBounceError(new Error("SMTP timeout")), false);
  });

  test("computes bounded jittered exponential backoff delay", () => {
    assert.equal(computeEmailRetryDelayMs(1, 1000, 10_000, () => 0.5), 750);
    assert.equal(computeEmailRetryDelayMs(3, 1000, 10_000, () => 1.0), 4000);
    assert.equal(computeEmailRetryDelayMs(10, 1000, 5_000, () => 1.0), 5000);
  });

  test("schedules nextRetryAt on transient failure and retries only failed recipients on cron", async () => {
    let currentTime = new Date("2026-12-17T00:00:00.000Z");
    const model = createLedgerModel({
      _id: "email-backoff-1",
      status: "scheduled",
      scheduledAt: new Date("2026-12-16T23:59:00.000Z"),
      dispatchAttempts: 0,
      maxRetryAttempts: 3,
      nextRetryAt: null,
      subject: "Hello",
      htmlContent: "<p>Hi</p>",
      deliveryRecipients: [],
      sentCount: 0,
      failedCount: 0,
    });

    let attempt = 0;
    const sentTo = [];
    const dispatcher = createScheduledEmailDispatcher({
      model,
      clock: () => currentTime,
      retryBaseDelayMs: 60_000,
      retryMaxDelayMs: 300_000,
      randomFn: () => 1.0,
      resolveRecipients: async () => [
        { email: "ok@example.com", name: "OK" },
        { email: "flaky@example.com", name: "Flaky" },
      ],
      sendMail: async ({ to }) => {
        attempt += 1;
        if (attempt === 2 && to === "flaky@example.com") {
          throw new Error("Transient 421 error");
        }
        sentTo.push(to);
      },
    });

    const first = await dispatcher.dispatchScheduledEmail("email-backoff-1", {
      source: "cron",
      now: currentTime,
    });
    assert.equal(first.claimed, true);
    assert.equal(model.doc.status, "failed");
    assert.equal(model.doc.sentCount, 1);
    assert.equal(model.doc.failedCount, 1);
    assert.equal(
      model.doc.nextRetryAt.toISOString(),
      "2026-12-17T00:01:00.000Z"
    );

    // Too early: cron must not claim before nextRetryAt
    const tooEarly = await dispatcher.dispatchScheduledEmail("email-backoff-1", {
      source: "cron",
      now: new Date("2026-12-17T00:00:30.000Z"),
    });
    assert.equal(tooEarly.claimed, false);

    // Due: cron retries only flaky@example.com
    currentTime = new Date("2026-12-17T00:01:00.000Z");
    const second = await dispatcher.dispatchScheduledEmail("email-backoff-1", {
      source: "cron",
      now: currentTime,
    });
    assert.equal(second.claimed, true);
    assert.equal(model.doc.status, "sent");
    assert.equal(model.doc.nextRetryAt, null);
    assert.deepEqual(sentTo, ["ok@example.com", "flaky@example.com"]);
  });

  test("marks permanent bounce as bounced and does not schedule retry", async () => {
    const now = new Date("2026-12-17T00:00:00.000Z");
    const model = createLedgerModel({
      _id: "email-bounce-1",
      status: "scheduled",
      scheduledAt: now,
      dispatchAttempts: 0,
      maxRetryAttempts: 3,
      subject: "Hello",
      htmlContent: "<p>Hi</p>",
      deliveryRecipients: [],
      sentCount: 0,
      failedCount: 0,
    });

    const dispatcher = createScheduledEmailDispatcher({
      model,
      clock: () => now,
      resolveRecipients: async () => [
        { email: "dead@example.com", name: "Dead" },
      ],
      sendMail: async () => {
        const err = new Error("550 5.1.1 Mailbox unavailable");
        err.responseCode = 550;
        throw err;
      },
    });

    await dispatcher.dispatchScheduledEmail("email-bounce-1", {
      source: "cron",
      now,
    });

    assert.equal(model.doc.status, "failed");
    assert.equal(model.doc.nextRetryAt, null);
    assert.equal(model.doc.deliveryRecipients[0].status, "bounced");
    assert.equal(model.doc.deliveryRecipients[0].permanentBounce, true);
  });
});
