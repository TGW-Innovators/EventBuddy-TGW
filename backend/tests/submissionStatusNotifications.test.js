const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  resolveSubmissionStatusRecipients,
  notifySubmissionStatus,
} = require("../utils/submissionStatusNotifications");

const submission = {
  _id: "submission-1",
  event: { _id: "event-1" },
  registration: "registration-1",
  participant: { _id: "submitter-1", email: "submitter@example.com" },
  projectTitle: "Project title",
  teamMembers: [{ email: "stale@example.com" }, { email: "pending@example.com" }],
};

function fakeModel(registrations, filters = []) {
  return {
    find(filter) {
      filters.push(filter);
      const query = {
        select: () => query,
        populate: () => query,
        limit: () => query,
        lean: async () => registrations,
      };
      return query;
    },
  };
}

const soloRegistration = {
  registrationType: "solo",
  participant: { email: " Lead@Example.COM " },
  teamMembers: [{ email: "stale@example.com", status: "accepted" }],
};
const teamRegistration = {
  registrationType: "team",
  participant: { email: " Lead@Example.COM " },
  teamMembers: [
    { email: " Submitter@example.COM ", status: "accepted", user: "submitter-1" },
    { email: "member@example.com", status: "accepted" },
    { email: " MEMBER@EXAMPLE.COM ", status: "accepted" },
    { email: "lead@example.com", status: "accepted" },
    { email: "pending@example.com", status: "pending" },
    { email: "declined@example.com", status: "declined" },
    { email: "unknown@example.com" },
    { email: "malformed,second@example.com", status: "accepted" },
  ],
};

test("confirmed solo registration notifies its lead only", async () => {
  const filters = [];
  const result = await resolveSubmissionStatusRecipients(submission, fakeModel([soloRegistration], filters));
  assert.deepEqual(result, ["lead@example.com"]);
  assert.deepEqual(filters, [{ event: "event-1", status: "registered", _id: "registration-1" }]);
});

test("current team lead and accepted members are deduplicated; pending, declined and snapshot emails are excluded", async () => {
  assert.deepEqual(
    await resolveSubmissionStatusRecipients(submission, fakeModel([teamRegistration])),
    ["lead@example.com", "submitter@example.com", "member@example.com"]
  );
});

test("legacy submission matches accepted membership by user or unlinked normalized email in the same event", async () => {
  const filters = [];
  const legacy = { ...submission, registration: undefined };
  const emails = await resolveSubmissionStatusRecipients(legacy, fakeModel([teamRegistration], filters));
  assert.deepEqual(emails, ["lead@example.com", "submitter@example.com", "member@example.com"]);
  assert.deepEqual(filters, [{
    event: "event-1", status: "registered",
    $or: [
      { participant: "submitter-1" },
      { teamMembers: { $elemMatch: { status: "accepted", user: "submitter-1" } } },
      { teamMembers: { $elemMatch: { status: "accepted", user: null, email: "submitter@example.com" } } },
    ],
  }]);
});

test("unconfirmed, missing or ambiguous registrations never use copied addresses or switch to another team", async () => {
  const filters = [];
  assert.deepEqual(await resolveSubmissionStatusRecipients(submission, fakeModel([], filters)), []);
  assert.equal(filters.length, 1);
  assert.equal(filters[0]._id, "registration-1");
  assert.deepEqual(
    await resolveSubmissionStatusRecipients({ ...submission, registration: undefined }, fakeModel([teamRegistration, soloRegistration])),
    []
  );
  assert.deepEqual(
    await resolveSubmissionStatusRecipients({ ...submission, registration: undefined }, fakeModel([])),
    []
  );
});

test("each recipient gets an individual email; provider failures do not prevent remaining deliveries or leak PII", async () => {
  const calls = [];
  const logs = [];
  const result = await notifySubmissionStatus(submission, "shortlisted", {
    model: fakeModel([teamRegistration]),
    sendMail(message) {
      calls.push(message);
      if (message.to === "lead@example.com") throw new Error("lead@example.com sensitive provider response");
      if (message.to === "member@example.com") return Promise.reject(new Error("member@example.com provider error"));
      return Promise.resolve();
    },
    logger: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
  });
  assert.deepEqual(calls.map((message) => message.to), ["lead@example.com", "submitter@example.com", "member@example.com"]);
  for (const message of calls) {
    assert.equal(typeof message.to, "string");
    assert.match(message.text, /shortlisted/);
  }
  assert.deepEqual(result, { recipientCount: 3, sentCount: 1, failedCount: 2, lookupFailed: false });
  assert.equal(logs.length, 1);
  assert.doesNotMatch(JSON.stringify(logs), /@example\.com|sensitive provider response/);
});

test("lookup failure is best-effort and emits only a sanitized outcome", async () => {
  let sent = 0;
  const logs = [];
  const result = await notifySubmissionStatus(submission, "rejected", {
    model: { find() { throw new Error("private@example.com database details"); } },
    sendMail() { sent++; },
    logger: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
  });
  assert.equal(sent, 0);
  assert.equal(result.lookupFailed, true);
  assert.doesNotMatch(JSON.stringify(logs), /private@example\.com|database details/);
});
