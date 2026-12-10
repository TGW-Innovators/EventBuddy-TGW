const test = require("node:test");
const assert = require("node:assert/strict");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const { resolveRecipients } = require("../utils/scheduledEmailDispatcher");

test("scheduled audiences include only confirmed team members and deduplicate addresses", async (t) => {
  const registrations = [
    { participant: { _id: "solo", email: " SOLO@example.com " }, teamMembers: [] },
    { participant: { _id: "leader", email: "leader@example.com" }, teamMembers: [
      { email: " LEADER@example.com ", status: "accepted" },
      { user: "member", email: "member@example.com", status: "accepted" },
      { email: "pending@example.com", status: "pending" },
      { email: "declined@example.com", status: "declined" },
      { email: "SOLO@example.com", status: "accepted" },
    ] },
  ];
  t.mock.method(Registration, "find", (query) => {
    assert.deepEqual(query, { event: "event", status: "registered" });
    return { populate: async () => registrations };
  });
  t.mock.method(Submission, "find", (query) => {
    assert.equal(query.event, "event");
    assert.ok(["shortlisted", "rejected"].includes(query.shortlistStatus));
    return { populate: async () => [
      { participant: { _id: "member", email: "member@example.com" },
        teamMembers: [{ email: "pending@example.com" }, { email: "declined@example.com" }] },
      { participant: { _id: "leader", email: "leader@example.com" } },
      { participant: { _id: "unknown", email: "unknown@example.com" } },
    ] };
  });
  for (const targetAudience of ["all_registered", "shortlisted", "rejected"]) {
    const recipients = await resolveRecipients({ event: "event", targetAudience });
    assert.deepEqual(recipients.map((r) => r.email).sort(), [
      "leader@example.com", "member@example.com", "solo@example.com",
    ]);
  }
  assert.deepEqual(await resolveRecipients({ targetAudience: "custom", customRecipients: [
    { email: " A@example.com " }, { email: "a@example.com" }, { email: "" },
  ] }), [{ email: "a@example.com", name: "" }]);
});
