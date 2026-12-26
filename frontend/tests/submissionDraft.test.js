import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  clearSubmissionDraft,
  createSubmissionDraft,
  getSubmissionDraftKey,
  loadSubmissionDraft,
  parseSubmissionDraft,
  isRoundOpen,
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

test("isRoundOpen rejects closed statuses and passed deadlines", () => {
  const now = Date.parse("2026-01-10T00:00:00Z");
  assert.equal(isRoundOpen({ status: "upcoming" }, now), true);
  assert.equal(isRoundOpen({ status: "active", submissionDeadline: "2026-01-11T00:00:00Z" }, now), true);
  assert.equal(isRoundOpen({ status: "completed" }, now), false);
  assert.equal(isRoundOpen({ status: "cancelled" }, now), false);
  assert.equal(isRoundOpen({ status: "active", submissionDeadline: "2026-01-09T00:00:00Z" }, now), false);
});
