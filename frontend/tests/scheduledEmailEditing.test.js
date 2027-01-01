import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseCustomRecipients,
  validateCustomRecipients,
  MAX_CUSTOM_RECIPIENTS,
} from "../src/utils/scheduledEmailEditing.js";

describe("scheduledEmailEditing custom recipients", () => {
  it("normalizes whitespace and case and deduplicates", () => {
    const parsed = parseCustomRecipients("  Alice@Example.com, alice@example.com , bob@example.com ");
    assert.deepEqual(parsed, [
      { email: "alice@example.com", name: "" },
      { email: "bob@example.com", name: "" },
    ]);
    assert.equal(validateCustomRecipients(parsed), null);
  });

  it("reports empty recipient lists", () => {
    assert.ok(validateCustomRecipients(parseCustomRecipients("   ,  ")));
  });

  it("reports malformed email addresses", () => {
    const parsed = parseCustomRecipients("not-an-email, user@, valid@example.com");
    const err = validateCustomRecipients(parsed);
    assert.ok(err);
    assert.ok(err.includes("not-an-email"));
    assert.ok(err.includes("user@"));
  });

  it("enforces MAX_CUSTOM_RECIPIENTS boundary", () => {
    const atLimit = Array.from({ length: MAX_CUSTOM_RECIPIENTS }, (_, i) => ({
      email: `user${i}@example.com`,
      name: "",
    }));
    assert.equal(validateCustomRecipients(atLimit), null);

    const overLimit = [...atLimit, { email: "extra@example.com", name: "" }];
    assert.ok(validateCustomRecipients(overLimit));
  });
});
