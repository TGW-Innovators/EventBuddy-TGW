import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  clearSubmissionDraft,
  createSubmissionDraft,
  getSubmissionDraftKey,
  loadSubmissionDraft,
  parseSubmissionDraft,
  isRoundOpen,
  resolveEventLoadResult,
  resolveRoundIdForDraft,
  resolveRoundsLoadResult,
  saveSubmissionDraft,
} from "../src/utils/submissionDraft.js";

function createMemoryStorage() {
  const values = new Map();
  return {
    values,
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
    removeItem(key) {
      values.delete(key);
    },
  };
}

const rounds = [
  { _id: "round-1", name: "Qualifier" },
  { _id: "round-2", name: "Finals" },
];

describe("submission draft persistence (#174)", () => {
  test("saves and restores all existing fields plus the selected round", () => {
    const storage = createMemoryStorage();
    const values = {
      projectTitle: "NeuralScan",
      projectDescription: "Diagnostics",
      repoUrl: "https://github.com/example/repo",
      demoUrl: "https://demo.example.test",
      videoUrl: "https://youtu.be/example",
      trackId: "track-1",
      roundId: "round-1",
    };

    const saved = saveSubmissionDraft(storage, "event-1", values);
    assert.equal(saved.roundId, "round-1");

    // Simulate a browser refresh: read back from the same localStorage.
    const restored = loadSubmissionDraft(storage, "event-1");
    assert.deepEqual(restored, values);
    assert.equal(resolveRoundIdForDraft(restored.roundId, rounds), "round-1");
  });

  test("keeps a valid restored round and clears a round that no longer exists", () => {
    const storage = createMemoryStorage();
    saveSubmissionDraft(storage, "event-1", {
      projectTitle: "NeuralScan",
      roundId: "round-2",
    });

    const restored = loadSubmissionDraft(storage, "event-1");
    assert.equal(resolveRoundIdForDraft(restored.roundId, rounds), "round-2");

    const remainingRounds = [{ _id: "round-1", name: "Qualifier" }];
    const validRoundId = resolveRoundIdForDraft(restored.roundId, remainingRounds);
    assert.equal(validRoundId, "");

    // Re-saving after clearing the stale selection removes roundId from the draft.
    saveSubmissionDraft(storage, "event-1", { ...restored, roundId: validRoundId });
    assert.equal(loadSubmissionDraft(storage, "event-1").roundId, "");
  });

  test("rejects invalid round identifiers and handles malformed drafts safely", () => {
    assert.equal(resolveRoundIdForDraft(null, rounds), "");
    assert.equal(resolveRoundIdForDraft("", rounds), "");
    assert.equal(resolveRoundIdForDraft(42, rounds), "");
    assert.equal(resolveRoundIdForDraft("removed-round", rounds), "");
    assert.equal(resolveRoundIdForDraft("round-1", null), "");

    assert.equal(parseSubmissionDraft("not json"), null);
    assert.equal(parseSubmissionDraft("[]"), null);
    assert.equal(parseSubmissionDraft(""), null);
    assert.deepEqual(createSubmissionDraft({ roundId: 123 }), {
      projectTitle: "",
      projectDescription: "",
      repoUrl: "",
      demoUrl: "",
      videoUrl: "",
      trackId: "",
      roundId: "",
    });
  });

  test("clears the draft after successful submission", () => {
    const storage = createMemoryStorage();
    saveSubmissionDraft(storage, "event-1", {
      projectTitle: "NeuralScan",
      roundId: "round-1",
    });
    assert.ok(storage.values.has(getSubmissionDraftKey("event-1")));

    clearSubmissionDraft(storage, "event-1");

    assert.equal(storage.values.has(getSubmissionDraftKey("event-1")), false);
    assert.equal(loadSubmissionDraft(storage, "event-1"), null);
  });

  test("drafts are isolated per event", () => {
    const storage = createMemoryStorage();
    saveSubmissionDraft(storage, "event-1", { roundId: "round-1" });
    saveSubmissionDraft(storage, "event-2", { roundId: "round-2" });

    assert.equal(loadSubmissionDraft(storage, "event-1").roundId, "round-1");
    assert.equal(loadSubmissionDraft(storage, "event-2").roundId, "round-2");
  });

  test("only a successful rounds response counts as loaded", () => {
    assert.deepEqual(
      resolveRoundsLoadResult({ status: "fulfilled", value: { data: { success: true, rounds } } }),
      { loaded: true, rounds }
    );
    assert.deepEqual(
      resolveRoundsLoadResult({ status: "fulfilled", value: { data: { success: true, rounds: null } } }),
      { loaded: true, rounds: [] }
    );

    // Rejected requests and unsuccessful or malformed responses are not an empty loaded list.
    for (const result of [
      { status: "rejected", reason: new Error("rounds API failed") },
      { status: "fulfilled", value: { data: { success: false, rounds: [] } } },
      { status: "fulfilled", value: { data: null } },
      { status: "fulfilled", value: {} },
      undefined,
    ]) {
      assert.deepEqual(resolveRoundsLoadResult(result), { loaded: false, rounds: [] });
    }
  });

  test("a failed rounds request does not clear the saved round selection", () => {
    const storage = createMemoryStorage();
    saveSubmissionDraft(storage, "event-1", {
      projectTitle: "NeuralScan",
      roundId: "round-1",
    });

    const result = resolveRoundsLoadResult({
      status: "rejected",
      reason: new Error("rounds API unavailable"),
    });
    assert.equal(result.loaded, false);
    assert.deepEqual(result.rounds, []);

    // The page keeps round validation and autosave gated while loaded is false,
    // so the saved draft and its validated roundId survive the request failure.
    const restored = loadSubmissionDraft(storage, "event-1");
    assert.equal(restored.roundId, "round-1");
  });
});

describe("event load validation for submission page (#304)", () => {
  const sampleEvent = { _id: "event-1", title: "Winter Hack" };

  test("returns loaded event for a valid successful response", () => {
    const result = resolveEventLoadResult({
      status: "fulfilled",
      value: { status: 200, data: { success: true, event: sampleEvent } },
    });
    assert.deepEqual(result, { loaded: true, event: sampleEvent, error: null });
  });

  test("maps HTTP 404 to a not_found error state", () => {
    const result = resolveEventLoadResult({
      status: "rejected",
      reason: { response: { status: 404, data: { message: "Event not found." } } },
    });
    assert.equal(result.loaded, false);
    assert.equal(result.event, null);
    assert.deepEqual(result.error, {
      kind: "not_found",
      status: 404,
      message: "Event not found.",
    });
  });

  test("maps HTTP 403 and 401 to an unauthorized error state", () => {
    for (const status of [403, 401]) {
      const result = resolveEventLoadResult({
        status: "rejected",
        reason: { response: { status, data: { message: "Access forbidden." } } },
      });
      assert.equal(result.loaded, false);
      assert.equal(result.event, null);
      assert.deepEqual(result.error, {
        kind: "unauthorized",
        status,
        message: "Access forbidden.",
      });
    }
  });

  test("maps network and server failures to a network error state", () => {
    const network = resolveEventLoadResult({
      status: "rejected",
      reason: new Error("Network Error"),
    });
    assert.equal(network.loaded, false);
    assert.equal(network.event, null);
    assert.equal(network.error.kind, "network");
    assert.equal(network.error.status, null);

    const serverErr = resolveEventLoadResult({
      status: "rejected",
      reason: { response: { status: 500, data: {} } },
    });
    assert.equal(serverErr.loaded, false);
    assert.equal(serverErr.error.kind, "network");
    assert.equal(serverErr.error.status, 500);
  });

  test("rejects unsuccessful or malformed event payloads", () => {
    for (const result of [
      { status: "fulfilled", value: { status: 200, data: { success: false, message: "Hidden event" } } },
      { status: "fulfilled", value: { status: 200, data: { success: true, event: null } } },
      { status: "fulfilled", value: { status: 200, data: { success: true, event: [] } } },
      { status: "fulfilled", value: { status: 200, data: null } },
    ]) {
      const resolved = resolveEventLoadResult(result);
      assert.equal(resolved.loaded, false);
      assert.equal(resolved.event, null);
      assert.equal(resolved.error.kind, "invalid");
    }

    const missing = resolveEventLoadResult(undefined);
    assert.equal(missing.loaded, false);
    assert.equal(missing.event, null);
    assert.equal(missing.error.kind, "network");
  });
});

test("isRoundOpen rejects closed statuses and passed deadlines", () => {
  const now = Date.parse("2026-01-10T00:00:00Z");
  assert.equal(isRoundOpen({ status: "upcoming" }, now), true);
  assert.equal(isRoundOpen({ status: "active", submissionDeadline: "2026-01-11T00:00:00Z" }, now), true);
  assert.equal(isRoundOpen({ status: "completed" }, now), false);
  assert.equal(isRoundOpen({ status: "cancelled" }, now), false);
  assert.equal(isRoundOpen({ status: "active", submissionDeadline: "2026-01-09T00:00:00Z" }, now), false);
});
