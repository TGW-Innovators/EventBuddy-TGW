const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveEffectiveScore,
  evaluateRoundProgression,
  hasManualAdvancementDecision,
  isSubmissionScreeningIncomplete,
} = require("../utils/roundProgression");

const t1 = new Date("2026-06-01T10:00:00.000Z");
const t2 = new Date("2026-06-01T11:00:00.000Z");
const t3 = new Date("2026-06-01T12:00:00.000Z");

describe("Round Progression Pure Scoring Service (#282)", () => {
  test("resolveEffectiveScore enforces latest-timestamp precedence and rejects stale/failed AI scores", () => {
    // AI score only
    const aiOnly = resolveEffectiveScore({
      status: "screened",
      screeningStatus: "completed",
      aiScore: 84,
      aiProcessedAt: t1,
    });
    assert.deepEqual(
      { valid: aiOnly.valid, score: aiOnly.score, source: aiOnly.source },
      { valid: true, score: 84, source: "ai" }
    );

    // Override >= aiProcessedAt wins
    const overrideNewer = resolveEffectiveScore({
      status: "screened",
      screeningStatus: "completed",
      aiScore: 60,
      aiProcessedAt: t1,
      judgeOverrides: [{ finalScore: 88, overriddenAt: t2 }],
    });
    assert.equal(overrideNewer.valid, true);
    assert.equal(overrideNewer.score, 88);
    assert.equal(overrideNewer.source, "manual_override");

    // Equal timestamps give precedence to manual override (>=)
    const equalTs = resolveEffectiveScore({
      status: "screened",
      screeningStatus: "completed",
      aiScore: 60,
      aiProcessedAt: t2,
      judgeOverrides: [{ finalScore: 79, overriddenAt: t2 }],
    });
    assert.equal(equalTs.score, 79);
    assert.equal(equalTs.source, "manual_override");

    // Newer completed AI re-screen supersedes older manual override
    const rescreenNewer = resolveEffectiveScore({
      status: "screened",
      screeningStatus: "completed",
      aiScore: 71,
      aiProcessedAt: t3,
      judgeOverrides: [{ finalScore: 90, overriddenAt: t2 }],
    });
    assert.equal(rescreenNewer.valid, true);
    assert.equal(rescreenNewer.score, 71);
    assert.equal(rescreenNewer.source, "ai");

    // Failed re-screening must NEVER reuse stale aiScore when no valid override exists
    const failedStaleAi = resolveEffectiveScore({
      status: "submitted",
      screeningStatus: "failed",
      aiScore: 92,
      aiProcessedAt: t1,
      judgeOverrides: [],
    });
    assert.equal(failedStaleAi.valid, false);
    assert.equal(failedStaleAi.score, null);
    assert.match(failedStaleAi.reason, /failed/i);

    // Out-of-range or NaN AI score is rejected explicitly rather than treated as 0
    for (const badAiScore of [-1, 101, NaN, Infinity, "85", null]) {
      const invalid = resolveEffectiveScore({
        status: "screened",
        screeningStatus: "completed",
        aiScore: badAiScore,
        aiProcessedAt: t1,
      });
      assert.equal(invalid.valid, false);
      assert.equal(invalid.score, null);
    }
  });

  test("elimination mode handles below/equal/above threshold, boundaries 0 and 100, ties, and ignores maxParticipants", () => {
    const round = {
      _id: "r1",
      name: "Round 1",
      order: 1,
      status: "completed",
      scoringMode: "elimination",
      autoAdvanceThreshold: 75,
      maxParticipants: 2, // Must NOT silently truncate tied/threshold qualifiers
    };

    const subs = [
      { _id: "s1", participant: "p1", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 74.99, aiProcessedAt: t1 },
      { _id: "s2", participant: "p2", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 75, aiProcessedAt: t1 },
      { _id: "s3", participant: "p3", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 75, aiProcessedAt: t1 },
      { _id: "s4", participant: "p4", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 92, aiProcessedAt: t1 },
    ];

    const plan = evaluateRoundProgression({ round, currentRoundSubmissions: subs });
    assert.equal(plan.blocked, false);
    assert.deepEqual(plan.summary, {
      totalSubmissions: 4,
      qualifiedCount: 3,
      eliminatedCount: 1,
      skippedCount: 0,
      preservedOverrideCount: 0,
      updatedCount: 4,
    });

    const byId = Object.fromEntries(plan.decisions.map((d) => [d.submissionId, d]));
    assert.equal(byId.s1.outcome, "eliminated");
    assert.equal(byId.s2.outcome, "qualified");
    assert.equal(byId.s3.outcome, "qualified");
    assert.equal(byId.s4.outcome, "qualified");

    // Threshold 0 advances 0-score valid submissions, NOT missing scores
    const zeroPlan = evaluateRoundProgression({
      round: { ...round, autoAdvanceThreshold: 0 },
      currentRoundSubmissions: [
        { _id: "s0", participant: "p0", status: "screened", screeningStatus: "completed", aiScore: 0, aiProcessedAt: t1 },
        { _id: "smiss", participant: "pm", status: "submitted", screeningStatus: null, aiScore: null, aiProcessedAt: null },
      ],
    });
    const zeroById = Object.fromEntries(zeroPlan.decisions.map((d) => [d.submissionId, d]));
    assert.equal(zeroById.s0.outcome, "qualified");
    assert.equal(zeroById.smiss.outcome, "skipped");

    // Threshold 100 requires score === 100
    const hundredPlan = evaluateRoundProgression({
      round: { ...round, autoAdvanceThreshold: 100 },
      currentRoundSubmissions: [
        { _id: "s99", participant: "p99", status: "screened", screeningStatus: "completed", aiScore: 99.9, aiProcessedAt: t1 },
        { _id: "s100", participant: "p100", status: "screened", screeningStatus: "completed", aiScore: 100, aiProcessedAt: t1 },
      ],
    });
    const hundredById = Object.fromEntries(hundredPlan.decisions.map((d) => [d.submissionId, d]));
    assert.equal(hundredById.s99.outcome, "eliminated");
    assert.equal(hundredById.s100.outcome, "qualified");
  });

  test("blocks with 409 when round status is upcoming/cancelled or screenings are queued/processing", () => {
    for (const status of ["upcoming", "cancelled"]) {
      const res = evaluateRoundProgression({
        round: { _id: "r1", order: 1, status, scoringMode: "elimination", autoAdvanceThreshold: 75 },
        currentRoundSubmissions: [],
      });
      assert.equal(res.blocked, true);
      assert.equal(res.statusCode, 409);
    }

    for (const incomplete of [
      { _id: "q1", participant: "p1", status: "screening_pending", screeningStatus: "queued" },
      { _id: "q2", participant: "p2", status: "screening", screeningStatus: "processing" },
      // Rescreen reset status to screening_pending even before worker clears screeningStatus
      { _id: "q3", participant: "p3", status: "screening_pending", screeningStatus: "completed", aiScore: 85, aiProcessedAt: t1 },
    ]) {
      assert.equal(isSubmissionScreeningIncomplete(incomplete), true);
      const res = evaluateRoundProgression({
        round: { _id: "r1", order: 1, status: "active", scoringMode: "elimination", autoAdvanceThreshold: 75 },
        currentRoundSubmissions: [
          incomplete,
          { _id: "ok", participant: "pok", status: "screened", screeningStatus: "completed", aiScore: 90, aiProcessedAt: t1 },
        ],
      });
      assert.equal(res.blocked, true);
      assert.equal(res.statusCode, 409);
      assert.deepEqual(res.blockingSubmissionIds, [incomplete._id]);
    }
  });

  test("accumulative mode computes mean across required non-cancelled rounds, rejects missing prior rounds & prior rejections unless manually authorized", () => {
    const r1 = { _id: "r1", order: 1, status: "completed" };
    const rCancelled = { _id: "rcanc", order: 2, status: "cancelled" }; // excluded as non-applicable
    const r3 = { _id: "r3", order: 3, status: "completed", scoringMode: "accumulative", autoAdvanceThreshold: 75 };

    const allRounds = [r1, rCancelled, r3];

    const currentSubs = [
      // p1: R1=70 (shortlisted), R3=80 -> mean 75 -> qualified
      { _id: "s3_p1", round: "r3", participant: "p1", registration: "reg1", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 80, aiProcessedAt: t1 },
      // p2: R1=60 (shortlisted), R3=80 -> mean 70 < 75 -> eliminated
      { _id: "s3_p2", round: "r3", participant: "p2", registration: "reg2", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 80, aiProcessedAt: t1 },
      // p3: missed R1 completely, R3=95 -> must NOT average [95]/1 or treat R1 as 0 -> skipped
      { _id: "s3_p3", round: "r3", participant: "p3", registration: "reg3", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 95, aiProcessedAt: t1 },
      // p4: R1=90 (rejected in R1), R3=90 without manual override -> skipped (ineligible)
      { _id: "s3_p4", round: "r3", participant: "p4", registration: "reg4", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 90, aiProcessedAt: t1 },
      // p5: R1=40 (rejected in R1), R3 manually shortlisted by organizer -> preserved_override
      { _id: "s3_p5", round: "r3", participant: "p5", registration: "reg5", status: "shortlisted", shortlistStatus: "shortlisted", manualDecision: { status: "shortlisted", decidedAt: t2 }, screeningStatus: "completed", aiScore: 90, aiProcessedAt: t1 },
      // p6: R1 has failed screening, R3=95 -> missing required R1 score -> skipped
      { _id: "s3_p6", round: "r3", participant: "p6", registration: "reg6", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 95, aiProcessedAt: t1 },
    ];

    const priorSubs = [
      { _id: "s1_p1", round: "r1", participant: "p1", registration: "reg1", status: "shortlisted", shortlistStatus: "shortlisted", screeningStatus: "completed", aiScore: 70, aiProcessedAt: t1 },
      { _id: "s1_p2", round: "r1", participant: "p2", registration: "reg2", status: "shortlisted", shortlistStatus: "shortlisted", screeningStatus: "completed", aiScore: 60, aiProcessedAt: t1 },
      { _id: "s1_p4", round: "r1", participant: "p4", registration: "reg4", status: "rejected", shortlistStatus: "rejected", screeningStatus: "completed", aiScore: 90, aiProcessedAt: t1 },
      { _id: "s1_p5", round: "r1", participant: "p5", registration: "reg5", status: "rejected", shortlistStatus: "rejected", screeningStatus: "completed", aiScore: 40, aiProcessedAt: t1 },
      { _id: "s1_p6", round: "r1", participant: "p6", registration: "reg6", status: "submitted", shortlistStatus: "pending", screeningStatus: "failed", aiScore: 99, aiProcessedAt: t1 },
    ];

    const plan = evaluateRoundProgression({
      round: r3,
      allRounds,
      currentRoundSubmissions: currentSubs,
      priorRoundSubmissions: priorSubs,
    });

    assert.equal(plan.blocked, false);
    assert.deepEqual(plan.summary, {
      totalSubmissions: 6,
      qualifiedCount: 1,
      eliminatedCount: 1,
      skippedCount: 3,
      preservedOverrideCount: 1,
      updatedCount: 2,
    });

    const byId = Object.fromEntries(plan.decisions.map((d) => [d.submissionId, d]));
    assert.equal(byId.s3_p1.outcome, "qualified");
    assert.equal(byId.s3_p1.effectiveScore, 75);
    assert.equal(byId.s3_p1.roundScores.length, 2);

    assert.equal(byId.s3_p2.outcome, "eliminated");
    assert.equal(byId.s3_p2.effectiveScore, 70);

    assert.equal(byId.s3_p3.outcome, "skipped");
    assert.equal(byId.s3_p3.effectiveScore, null);
    assert.match(byId.s3_p3.reason, /Missing required submission/i);

    assert.equal(byId.s3_p4.outcome, "skipped");
    assert.equal(byId.s3_p4.effectiveScore, null);
    assert.match(byId.s3_p4.reason, /rejected in prior round/i);

    assert.equal(byId.s3_p5.outcome, "preserved_override");
    assert.equal(byId.s3_p5.manualOverridePreserved, true);
    assert.equal(byId.s3_p5.nextStatus, "shortlisted");

    assert.equal(byId.s3_p6.outcome, "skipped");
    assert.equal(byId.s3_p6.effectiveScore, null);
    assert.match(byId.s3_p6.reason, /failed/i);
  });

  test("accumulative mode blocks with 409 if a relevant prior-round screening is queued or processing, and elimination evaluates independently of prior rejection", () => {
    const r1 = { _id: "r1", order: 1, status: "completed" };
    const r2 = { _id: "r2", order: 2, status: "active", scoringMode: "accumulative", autoAdvanceThreshold: 70 };

    const blockedPlan = evaluateRoundProgression({
      round: r2,
      allRounds: [r1, r2],
      currentRoundSubmissions: [
        { _id: "s2_p1", round: "r2", participant: "p1", status: "screened", screeningStatus: "completed", aiScore: 85, aiProcessedAt: t1 },
      ],
      priorRoundSubmissions: [
        { _id: "s1_p1", round: "r1", participant: "p1", status: "screening", screeningStatus: "processing" },
      ],
    });
    assert.equal(blockedPlan.blocked, true);
    assert.equal(blockedPlan.statusCode, 409);
    assert.deepEqual(blockedPlan.blockingSubmissionIds, ["s1_p1"]);

    // Elimination evaluates Round 2 independently even if p1 was rejected in Round 1
    const elimPlan = evaluateRoundProgression({
      round: { ...r2, scoringMode: "elimination" },
      allRounds: [r1, r2],
      currentRoundSubmissions: [
        { _id: "s2_p1", round: "r2", participant: "p1", status: "screened", shortlistStatus: "pending", screeningStatus: "completed", aiScore: 85, aiProcessedAt: t1 },
      ],
      priorRoundSubmissions: [
        { _id: "s1_p1", round: "r1", participant: "p1", status: "rejected", shortlistStatus: "rejected", screeningStatus: "completed", aiScore: 20, aiProcessedAt: t1 },
      ],
    });
    assert.equal(elimPlan.blocked, false);
    assert.equal(elimPlan.decisions[0].outcome, "qualified");
    assert.equal(elimPlan.decisions[0].effectiveScore, 85);
  });

  test("preserves manual advancement decisions (shortlisted, rejected, winner) regardless of automatic scores", () => {
    const subs = [
      // Low score, manually shortlisted -> preserved
      { _id: "m1", participant: "p1", status: "shortlisted", shortlistStatus: "shortlisted", manualDecision: { status: "shortlisted", decidedAt: t2 }, screeningStatus: "completed", aiScore: 20, aiProcessedAt: t1 },
      // High score, manually rejected -> preserved
      { _id: "m2", participant: "p2", status: "rejected", shortlistStatus: "rejected", manualDecision: { status: "rejected", decidedAt: t2 }, screeningStatus: "completed", aiScore: 99, aiProcessedAt: t1 },
      // Legacy winner without manualDecision subdoc -> preserved
      { _id: "m3", participant: "p3", status: "winner", shortlistStatus: "shortlisted", screeningStatus: "completed", aiScore: 50, aiProcessedAt: t1 },
      // Previously shortlisted via automatic progression (no manualDecision) falling below new threshold -> eliminated + lostShortlist
      { _id: "a1", participant: "p4", status: "shortlisted", shortlistStatus: "shortlisted", screeningStatus: "completed", aiScore: 70, aiProcessedAt: t1 },
    ];

    for (const s of subs.slice(0, 3)) {
      assert.equal(hasManualAdvancementDecision(s), true);
    }
    assert.equal(hasManualAdvancementDecision(subs[3]), false);

    const plan = evaluateRoundProgression({
      round: { _id: "r1", order: 1, status: "completed", scoringMode: "elimination", autoAdvanceThreshold: 75 },
      currentRoundSubmissions: subs,
    });

    assert.deepEqual(plan.summary, {
      totalSubmissions: 4,
      qualifiedCount: 0,
      eliminatedCount: 1,
      skippedCount: 0,
      preservedOverrideCount: 3,
      updatedCount: 1,
    });

    const byId = Object.fromEntries(plan.decisions.map((d) => [d.submissionId, d]));
    assert.equal(byId.m1.outcome, "preserved_override");
    assert.equal(byId.m1.changed, false);
    assert.equal(byId.m2.outcome, "preserved_override");
    assert.equal(byId.m2.changed, false);
    assert.equal(byId.m3.outcome, "preserved_override");
    assert.equal(byId.m3.changed, false);
    assert.equal(byId.a1.outcome, "eliminated");
    assert.equal(byId.a1.lostShortlist, true);
    assert.equal(byId.a1.nextStatus, "rejected");
  });

  test("handles empty rounds, team registration matching without cross-registration leakage, and blocks duplicate/ambiguous round orders", () => {
    const emptyPlan = evaluateRoundProgression({
      round: { _id: "r1", order: 1, status: "active", scoringMode: "elimination", autoAdvanceThreshold: 75 },
      currentRoundSubmissions: [],
    });
    assert.equal(emptyPlan.blocked, false);
    assert.equal(emptyPlan.summary.totalSubmissions, 0);
    assert.equal(emptyPlan.summary.updatedCount, 0);
    assert.deepEqual(emptyPlan.decisions, []);

    const dupOrderPlan = evaluateRoundProgression({
      round: { _id: "r2", order: 2, status: "completed", scoringMode: "accumulative", autoAdvanceThreshold: 75 },
      allRounds: [
        { _id: "r1a", order: 1, status: "completed" },
        { _id: "r1b", order: 1, status: "completed" },
        { _id: "r2", order: 2, status: "completed" },
      ],
      currentRoundSubmissions: [],
    });
    assert.equal(dupOrderPlan.blocked, true);
    assert.equal(dupOrderPlan.statusCode, 409);
    assert.match(dupOrderPlan.conflictReason, /Duplicate round order 1/i);

    // Registration matching: different teammate in R2 shares team regTeam; switched registration must NOT inherit old reg score
    const teamPlan = evaluateRoundProgression({
      round: { _id: "r2", order: 2, status: "completed", scoringMode: "accumulative", autoAdvanceThreshold: 75 },
      allRounds: [
        { _id: "r1", order: 1, status: "completed" },
        { _id: "r2", order: 2, status: "completed" },
      ],
      currentRoundSubmissions: [
        { _id: "s2_team", round: "r2", participant: "teammate2", registration: "regTeam", status: "screened", screeningStatus: "completed", aiScore: 80, aiProcessedAt: t1 },
        { _id: "s2_switched", round: "r2", participant: "pSwitch", registration: "regNew", status: "screened", screeningStatus: "completed", aiScore: 90, aiProcessedAt: t1 },
      ],
      priorRoundSubmissions: [
        { _id: "s1_team", round: "r1", participant: "teammate1", registration: "regTeam", status: "shortlisted", screeningStatus: "completed", aiScore: 70, aiProcessedAt: t1 },
        { _id: "s1_switched", round: "r1", participant: "pSwitch", registration: "regOld", status: "shortlisted", screeningStatus: "completed", aiScore: 90, aiProcessedAt: t1 },
      ],
    });
    const byId = Object.fromEntries(teamPlan.decisions.map((d) => [d.submissionId, d]));
    assert.equal(byId.s2_team.outcome, "qualified");
    assert.equal(byId.s2_team.effectiveScore, 75);
    assert.equal(byId.s2_switched.outcome, "skipped");
  });

  test("ignores stale manualDecision when status was subsequently reset (e.g., via re-screen)", () => {
    const staleRescreened = {
      _id: "s_stale_manual",
      participant: "p1",
      status: "screened",
      shortlistStatus: "pending",
      manualDecision: { status: "shortlisted", decidedAt: t1 },
      screeningStatus: "completed",
      aiScore: 60,
      aiProcessedAt: t2,
    };

    assert.equal(hasManualAdvancementDecision(staleRescreened), false);

    const plan = evaluateRoundProgression({
      round: {
        _id: "r1",
        order: 1,
        status: "completed",
        scoringMode: "elimination",
        autoAdvanceThreshold: 75,
      },
      currentRoundSubmissions: [staleRescreened],
    });
    assert.equal(plan.decisions[0].outcome, "eliminated");
    assert.equal(plan.decisions[0].nextStatus, "rejected");
  });
});
