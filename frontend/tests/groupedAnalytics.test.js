import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { groupedAnalyticsSections, scoreRangeLabel } from "../src/utils/groupedAnalytics.js";

test("builds round and track sections from the analytics response", () => {
  const sections = groupedAnalyticsSections({
    groupedByRound: [
      { id: "r1", name: "Qualification", total: 4, screened: 3, shortlisted: 1, avgScore: 70, minScore: 50, maxScore: 90 },
      { id: null, name: "Unassigned", total: 1, screened: 0, shortlisted: 0, avgScore: 0, minScore: null, maxScore: null },
    ],
    groupedByTrack: [
      { id: "t1", name: "AI", total: 5, screened: 3, shortlisted: 1, avgScore: 70, minScore: 50, maxScore: 90 },
    ],
  });
  assert.deepEqual(sections.map((s) => s.title), ["Submissions by Round", "Submissions by Track"]);
  assert.equal(sections[0].rows[1].name, "Unassigned");
  assert.equal(sections[1].rows[0].total, 5);
});

test("missing or malformed grouped fields render no sections", () => {
  assert.deepEqual(groupedAnalyticsSections(null), []);
  assert.deepEqual(groupedAnalyticsSections({ total: 3 }), []);
  assert.deepEqual(groupedAnalyticsSections({ groupedByRound: "nope", groupedByTrack: [] }), []);
});

test("score range label covers empty, single, and spread scores", () => {
  assert.equal(scoreRangeLabel({ minScore: null, maxScore: null }), "No scores yet");
  assert.equal(scoreRangeLabel({ minScore: 80, maxScore: 80 }), "80");
  assert.equal(scoreRangeLabel({ minScore: 50, maxScore: 90 }), "50 to 90");
});

test("organizer dashboard renders the grouped analytics tables", async () => {
  const source = await readFile(new URL("../src/pages/AiOrganizerDashboard.jsx", import.meta.url), "utf8");
  assert.match(source, /groupedAnalyticsSections\(analytics\)/);
  assert.match(source, /Submissions by Round|section\.title/);
  assert.match(source, /Shortlisted/);
  assert.match(source, /Average Score/);
});
