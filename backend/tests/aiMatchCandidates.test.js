process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  getAiMatchBudget,
  measureAiMatchPrompt,
  selectAiMatchCandidates,
  isProviderContextLimitError,
} = require("../utils/aiMatchCandidates");

const myProfile = {
  skills: ["React"],
  lookingFor: ["Node.js"],
  preferredTrack: "Web",
};

function candidate(id, skills, lookingFor, track = "Web") {
  return {
    id,
    name: id,
    skills,
    lookingFor,
    experience: "intermediate",
    bio: "",
    preferredTrack: track,
  };
}

describe("AI teammate candidate bounding", () => {
  test("returns an empty selection for zero candidates", () => {
    const result = selectAiMatchCandidates(myProfile, [], {
      maxCandidates: 5,
      promptCharBudget: 1000,
    });
    assert.deepEqual(result.candidates, []);
    assert.equal(result.bounded, false);
    assert.equal(result.evaluatedCount, 0);
    assert.equal(result.eligibleCount, 0);
  });

  test("keeps a small eligible set intact and ranks skill overlap first", () => {
    const seekers = [
      candidate("low", ["Python"], ["Go"], "AI"),
      candidate("high", ["Node.js"], ["React"], "Web"),
    ];
    const result = selectAiMatchCandidates(myProfile, seekers, {
      maxCandidates: 5,
      promptCharBudget: 4000,
    });
    assert.equal(result.bounded, false);
    assert.deepEqual(result.candidates.map((row) => row.id), ["high", "low"]);
  });

  test("caps a large eligible set and reports a bounded subset", () => {
    const seekers = Array.from({ length: 12 }, (_, index) =>
      candidate(`seeker-${String(index).padStart(2, "0")}`, ["Node.js"], ["React"])
    );
    const result = selectAiMatchCandidates(myProfile, seekers, {
      maxCandidates: 4,
      promptCharBudget: 20000,
    });
    assert.equal(result.bounded, true);
    assert.equal(result.evaluatedCount, 4);
    assert.equal(result.eligibleCount, 12);
    assert.equal(result.candidates.length, 4);
  });

  test("stops adding candidates when the prompt character budget is exhausted", () => {
    const seekers = [
      candidate("a", ["Node.js"], ["React"]),
      candidate("b", ["Node.js"], ["React"]),
      candidate("c", ["Node.js"], ["React"]),
    ];
    const oneCandidateBudget = measureAiMatchPrompt(myProfile, [seekers[0]]);
    const result = selectAiMatchCandidates(myProfile, seekers, {
      maxCandidates: 10,
      promptCharBudget: oneCandidateBudget,
    });
    assert.equal(result.candidates.length, 1);
    assert.equal(result.bounded, true);
    assert.ok(result.promptChars <= oneCandidateBudget);
  });

  test("does not select an oversized first candidate", () => {
    const huge = candidate("huge", ["Node.js"], ["React"]);
    huge.bio = "x".repeat(500);
    const small = candidate("small", ["Node.js"], ["React"]);
    const budget = measureAiMatchPrompt(myProfile, [small]);
    const result = selectAiMatchCandidates(myProfile, [huge, small], {
      maxCandidates: 10,
      promptCharBudget: budget,
    });
    assert.deepEqual(result.candidates.map((row) => row.id), ["small"]);
    assert.equal(result.bounded, true);
    assert.ok(measureAiMatchPrompt(myProfile, result.candidates) <= budget);
  });

  test("returns no candidates when the profile already exceeds the prompt budget", () => {
    const seekers = [candidate("a", ["Node.js"], ["React"])];
    const result = selectAiMatchCandidates(myProfile, seekers, {
      maxCandidates: 10,
      promptCharBudget: 20,
    });
    assert.deepEqual(result.candidates, []);
    assert.equal(result.evaluatedCount, 0);
    assert.equal(result.bounded, true);
  });

  test("falls back to defaults for invalid budget environment values", () => {
    const budget = getAiMatchBudget({
      AI_MATCH_MAX_CANDIDATES: "nope",
      AI_MATCH_PROMPT_CHAR_BUDGET: "-4",
    });
    assert.equal(budget.maxCandidates, 20);
    assert.equal(budget.promptCharBudget, 12000);
  });

  test("detects provider context-limit errors", () => {
    assert.equal(
      isProviderContextLimitError(new Error("This model's maximum context length is 8192 tokens")),
      true
    );
    assert.equal(isProviderContextLimitError(new Error("network timeout")), false);
  });
});
