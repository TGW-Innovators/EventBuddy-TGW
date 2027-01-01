const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  readEmailFields,
  MAX_CUSTOM_RECIPIENTS,
} = require("../routes/emailScheduler");
const ScheduledEmail = require("../models/ScheduledEmail");

const basePayload = {
  subject: "Hello",
  htmlContent: "<p>World</p>",
  targetAudience: "custom",
  scheduledAt: "2027-01-01T12:00:00.000Z",
};

describe("Email Scheduler customRecipients validation", () => {
  it("normalizes whitespace and case and deduplicates valid recipients", () => {
    const result = readEmailFields({
      ...basePayload,
      customRecipients: [
        { email: "  Alice@Example.com ", name: " Alice " },
        { email: "alice@example.com", name: "Duplicate" },
        { email: "bob@example.com" },
      ],
    });

    assert.deepEqual(result.customRecipients, [
      { email: "alice@example.com", name: "Alice" },
      { email: "bob@example.com", name: "" },
    ]);
  });

  it("rejects empty or non-array customRecipients", () => {
    assert.throws(
      () => readEmailFields({ ...basePayload, customRecipients: [] }),
      { statusCode: 400 }
    );
    assert.throws(
      () => readEmailFields({ ...basePayload, customRecipients: null }),
      { statusCode: 400 }
    );
  });

  it("rejects malformed email addresses", () => {
    assert.throws(
      () =>
        readEmailFields({
          ...basePayload,
          customRecipients: [{ email: "not-an-email" }, { email: "user@" }],
        }),
      (err) => err.statusCode === 400 && err.message.includes("not-an-email")
    );
  });

  it("enforces MAX_CUSTOM_RECIPIENTS boundary", () => {
    const atLimit = Array.from({ length: MAX_CUSTOM_RECIPIENTS }, (_, i) => ({
      email: `user${i}@example.com`,
    }));
    const validResult = readEmailFields({ ...basePayload, customRecipients: atLimit });
    assert.equal(validResult.customRecipients.length, MAX_CUSTOM_RECIPIENTS);

    const overLimit = [
      ...atLimit,
      { email: `user${MAX_CUSTOM_RECIPIENTS}@example.com` },
    ];
    assert.throws(
      () => readEmailFields({ ...basePayload, customRecipients: overLimit }),
      { statusCode: 400 }
    );
  });

  it("rejects malformed customRecipients at the Mongoose schema level", () => {
    const doc = new ScheduledEmail({
      event: "507f1f77bcf86cd799439011",
      organizer: "507f1f77bcf86cd799439012",
      ...basePayload,
      customRecipients: [{ email: "not-an-email" }],
    });
    const err = doc.validateSync();
    assert.ok(err, "Expected Mongoose validation error");
    assert.ok(err.errors["customRecipients.0.email"]);
  });
});
