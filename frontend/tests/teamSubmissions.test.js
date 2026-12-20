import { test } from "node:test";
import assert from "node:assert/strict";
import { findRegistrationSubmission } from "../src/utils/teamSubmissions.js";

test("only the submitting solo participant matches with blank team names", () => {
  const a = { participant: { _id: "a" }, registrationType: "solo", teamName: "" };
  const b = { participant: "b", registrationType: "solo", teamName: "" };
  const submission = { participant: "a", teamName: "" };
  assert.equal(findRegistrationSubmission(a, [submission]), submission);
  assert.equal(findRegistrationSubmission(b, [submission]), undefined);
});

test("team leader and teammate IDs match independently of team names", () => {
  const a = { participant: "a", registrationType: "team", teamName: "Same", teamMembers: [{ user: { _id: "member-a" } }] };
  const b = { participant: "b", registrationType: "team", teamName: "Same", teamMembers: [{ user: "member-b" }] };
  const first = { participant: { _id: "member-a" }, teamName: "" };
  const second = { participant: { _id: "b" }, teamName: "Same" };
  assert.equal(findRegistrationSubmission(a, [second, first]), first);
  assert.equal(findRegistrationSubmission(b, [first, second]), second);
});

test("missing and blank IDs never match, even with identical names", () => {
  for (const participant of [undefined, null, "", " ", {}, { _id: "" }]) {
    assert.equal(findRegistrationSubmission({ participant, teamName: "Same" }, [{ participant, teamName: "Same" }]), undefined);
    assert.equal(findRegistrationSubmission({ participant: "a", teamName: "Same" }, [{ participant, teamName: "Same" }]), undefined);
  }
});

test("explicitly different event IDs never match", () => {
  assert.equal(findRegistrationSubmission({ participant: "a", event: "event-a" }, [{ participant: "a", event: { _id: "event-b" } }]), undefined);
});

test("solo registration ignores teammate records and legacy submittedBy", () => {
  const registration = { participant: "a", registrationType: "solo", teamMembers: [{ user: "b" }] };
  assert.equal(findRegistrationSubmission(registration, [{ participant: "b", submittedBy: { _id: "a" } }]), undefined);
});
