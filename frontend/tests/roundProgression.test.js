import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  SCORING_MODE_OPTIONS,
  getScoringModeOption,
  validateRoundConfig,
  buildRoundPayload,
  canAdvanceRound,
  getAdvanceConfirmationSummary,
  formatAdvancementResult,
  extractAdvancementError,
} from "../src/utils/roundProgression.js";

function makeValidRoundForm(overrides = {}) {
  return {
    name: "Qualifier Round",
    description: "Initial technical screening",
    roundType: "online",
    order: 1,
    status: "upcoming",
    scoringMode: "elimination",
    autoAdvanceThreshold: 75,
    startDate: "2026-12-10T09:00",
    endDate: "2026-12-10T18:00",
    submissionDeadline: "2026-12-10T17:00",
    maxParticipants: "100",
    isPublic: true,
    ...overrides,
  };
}

describe("SCORING_MODE_OPTIONS & getScoringModeOption", () => {
  test("exports elimination and accumulative options with labels and descriptions", () => {
    assert.equal(SCORING_MODE_OPTIONS.length, 2);
    assert.deepEqual(
      SCORING_MODE_OPTIONS.map((opt) => opt.value),
      ["elimination", "accumulative"]
    );
    for (const option of SCORING_MODE_OPTIONS) {
      assert.equal(typeof option.label, "string");
      assert.ok(option.label.trim().length > 0);
      assert.equal(typeof option.description, "string");
      assert.ok(option.description.trim().length > 0);
    }
  });

  test("getScoringModeOption returns matching option for valid modes", () => {
    const elimination = getScoringModeOption("elimination");
    assert.equal(elimination.value, "elimination");
    assert.equal(elimination.label, "Elimination (Current Round)");

    const accumulative = getScoringModeOption("accumulative");
    assert.equal(accumulative.value, "accumulative");
    assert.equal(accumulative.label, "Accumulative (Cumulative Average)");
  });

  test("getScoringModeOption falls back to elimination for unknown or missing modes", () => {
    for (const mode of ["weighted", "average", "", null, undefined, 123]) {
      const result = getScoringModeOption(mode);
      assert.equal(result.value, "elimination");
      assert.equal(result, SCORING_MODE_OPTIONS[0]);
    }
  });
});

describe("validateRoundConfig", () => {
  test("accepts valid elimination and accumulative round configs", () => {
    for (const scoringMode of ["elimination", "accumulative"]) {
      const res = validateRoundConfig(makeValidRoundForm({ scoringMode }));
      assert.equal(res.valid, true);
      assert.deepEqual(res.errors, {});
      assert.equal(res.firstError, null);
      assert.ok(res.resolvedDates.startDate instanceof Date);
      assert.ok(res.resolvedDates.endDate instanceof Date);
      assert.ok(res.resolvedDates.submissionDeadline instanceof Date);
    }
  });

  test("accepts boundary thresholds 0, 100, and decimal 82.5 (number or numeric string)", () => {
    for (const threshold of [0, 100, 82.5, "0", " 0 ", "100", "82.5"]) {
      const res = validateRoundConfig(
        makeValidRoundForm({ autoAdvanceThreshold: threshold })
      );
      assert.equal(res.valid, true, `Expected threshold ${String(threshold)} to be valid`);
      assert.equal(res.errors.autoAdvanceThreshold, undefined);
    }
  });

  test("rejects invalid thresholds", () => {
    const invalidThresholds = [
      -1,
      -0.01,
      100.1,
      150,
      "",
      "  ",
      "abc",
      null,
      true,
      false,
      NaN,
      Infinity,
      -Infinity,
      {},
      [],
    ];

    for (const threshold of invalidThresholds) {
      const res = validateRoundConfig(
        makeValidRoundForm({ autoAdvanceThreshold: threshold })
      );
      assert.equal(
        res.valid,
        false,
        `Expected threshold ${String(threshold)} to be invalid`
      );
      assert.equal(
        res.errors.autoAdvanceThreshold,
        "Auto-advance threshold must be a finite number between 0 and 100."
      );
    }
  });

  test("falls back to existingRound.autoAdvanceThreshold when omitted in formData", () => {
    const formWithoutThreshold = makeValidRoundForm();
    delete formWithoutThreshold.autoAdvanceThreshold;

    const validWithExistingZero = validateRoundConfig(formWithoutThreshold, {
      autoAdvanceThreshold: 0,
    });
    assert.equal(validWithExistingZero.valid, true);

    const invalidWithoutExisting = validateRoundConfig(formWithoutThreshold, {});
    assert.equal(invalidWithoutExisting.valid, false);
    assert.ok(invalidWithoutExisting.errors.autoAdvanceThreshold);
  });

  test("rejects invalid scoringMode and falls back to existingRound or elimination when undefined", () => {
    for (const mode of ["weighted", "", null, "ELIMINATION", 42]) {
      const res = validateRoundConfig(makeValidRoundForm({ scoringMode: mode }));
      assert.equal(res.valid, false);
      assert.equal(
        res.errors.scoringMode,
        "Scoring mode must be either elimination or accumulative."
      );
    }

    const formWithoutMode = makeValidRoundForm();
    delete formWithoutMode.scoringMode;
    assert.equal(validateRoundConfig(formWithoutMode, {}).valid, true);
    assert.equal(
      validateRoundConfig(formWithoutMode, { scoringMode: "accumulative" }).valid,
      true
    );
    assert.equal(
      validateRoundConfig(formWithoutMode, { scoringMode: "invalid" }).valid,
      false
    );
  });

  test("validates round name presence and max length", () => {
    const blankName = validateRoundConfig(makeValidRoundForm({ name: "   " }));
    assert.equal(blankName.valid, false);
    assert.equal(blankName.errors.name, "Round name is required.");

    const exact100 = validateRoundConfig(
      makeValidRoundForm({ name: "A".repeat(100) })
    );
    assert.equal(exact100.valid, true);

    const over100 = validateRoundConfig(
      makeValidRoundForm({ name: "A".repeat(101) })
    );
    assert.equal(over100.valid, false);
    assert.equal(over100.errors.name, "Round name cannot exceed 100 characters.");
  });

  test("handles valid, 0, omitted/blank, and invalid order values", () => {
    for (const validOrder of [0, "0", 1, "2", 10, undefined, null, "", "   "]) {
      const res = validateRoundConfig(makeValidRoundForm({ order: validOrder }));
      assert.equal(res.valid, true, `Expected order ${String(validOrder)} to be valid`);
      assert.equal(res.errors.order, undefined);
    }

    for (const invalidOrder of ["abc", NaN, Infinity, -Infinity, true, {}]) {
      const res = validateRoundConfig(makeValidRoundForm({ order: invalidOrder }));
      assert.equal(
        res.valid,
        false,
        `Expected order ${String(invalidOrder)} to be invalid`
      );
      assert.equal(
        res.errors.order,
        "Round order must be a valid finite number."
      );
    }
  });

  test("validates date formats and chronological ordering", () => {
    const invalidDates = validateRoundConfig(
      makeValidRoundForm({
        startDate: "invalid-date",
        endDate: "also-invalid",
        submissionDeadline: "bad-deadline",
      })
    );
    assert.equal(invalidDates.valid, false);
    assert.equal(
      invalidDates.errors.startDate,
      "Please enter a valid start date and time."
    );
    assert.equal(
      invalidDates.errors.endDate,
      "Please enter a valid end date and time."
    );
    assert.equal(
      invalidDates.errors.submissionDeadline,
      "Please enter a valid submission deadline and time."
    );

    const equalStartEnd = validateRoundConfig(
      makeValidRoundForm({
        startDate: "2026-12-10T10:00",
        endDate: "2026-12-10T10:00",
        submissionDeadline: "",
      })
    );
    assert.equal(equalStartEnd.valid, false);
    assert.equal(
      equalStartEnd.errors.endDate,
      "Round start date must be earlier than end date."
    );

    const startAfterEnd = validateRoundConfig(
      makeValidRoundForm({
        startDate: "2026-12-10T12:00",
        endDate: "2026-12-10T10:00",
        submissionDeadline: "",
      })
    );
    assert.equal(startAfterEnd.valid, false);
    assert.equal(
      startAfterEnd.errors.endDate,
      "Round start date must be earlier than end date."
    );

    const deadlineAfterEnd = validateRoundConfig(
      makeValidRoundForm({
        startDate: "2026-12-10T09:00",
        endDate: "2026-12-10T18:00",
        submissionDeadline: "2026-12-10T18:01",
      })
    );
    assert.equal(deadlineAfterEnd.valid, false);
    assert.equal(
      deadlineAfterEnd.errors.submissionDeadline,
      "Submission deadline must be at or before the round end date."
    );

    const deadlineAtEnd = validateRoundConfig(
      makeValidRoundForm({
        startDate: "2026-12-10T09:00",
        endDate: "2026-12-10T18:00",
        submissionDeadline: "2026-12-10T18:00",
      })
    );
    assert.equal(deadlineAtEnd.valid, true);
  });
});

describe("buildRoundPayload", () => {
  test("preserves threshold 0 and order 0, trims strings, converts blank maxParticipants to null, and formats ISO dates", () => {
    const start = new Date("2026-12-10T09:00:00.000Z");
    const end = new Date("2026-12-10T18:00:00.000Z");
    const deadline = new Date("2026-12-10T17:00:00.000Z");

    const payload = buildRoundPayload(
      {
        name: "  Round Zero  ",
        description: "  Trimmed description  ",
        roundType: "shortlist",
        status: "active",
        scoringMode: "accumulative",
        autoAdvanceThreshold: 0,
        order: 0,
        maxParticipants: "   ",
        isPublic: false,
      },
      {},
      {
        startDate: start,
        endDate: end,
        submissionDeadline: deadline,
      }
    );

    assert.deepEqual(payload, {
      name: "Round Zero",
      description: "Trimmed description",
      roundType: "shortlist",
      status: "active",
      scoringMode: "accumulative",
      autoAdvanceThreshold: 0,
      order: 0,
      maxParticipants: null,
      startDate: "2026-12-10T09:00:00.000Z",
      endDate: "2026-12-10T18:00:00.000Z",
      submissionDeadline: "2026-12-10T17:00:00.000Z",
      isPublic: false,
    });
  });

  test("preserves string '0' for threshold and order, omits blank order, and converts numeric maxParticipants", () => {
    const payloadWithStringZero = buildRoundPayload({
      name: "Finals",
      order: "0",
      autoAdvanceThreshold: "0",
      maxParticipants: "50",
    });

    assert.equal(payloadWithStringZero.order, 0);
    assert.equal(payloadWithStringZero.autoAdvanceThreshold, 0);
    assert.equal(payloadWithStringZero.maxParticipants, 50);

    const payloadWithBlankOrder = buildRoundPayload({
      name: "Auto Order Round",
      order: "",
      maxParticipants: 0,
    });

    assert.equal("order" in payloadWithBlankOrder, false);
    assert.equal(payloadWithBlankOrder.maxParticipants, 0);
    assert.equal(payloadWithBlankOrder.autoAdvanceThreshold, 75);
    assert.equal(payloadWithBlankOrder.scoringMode, "elimination");
    assert.equal(payloadWithBlankOrder.startDate, null);
    assert.equal(payloadWithBlankOrder.endDate, null);
    assert.equal(payloadWithBlankOrder.submissionDeadline, null);
  });

  test("resolves date inputs to ISO strings when pre-resolvedDates is not provided", () => {
    const payload = buildRoundPayload({
      name: "Dated Round",
      startDate: "2026-12-10T09:00",
      endDate: "2026-12-10T18:00",
      submissionDeadline: "",
    });

    assert.equal(
      payload.startDate,
      new Date("2026-12-10T09:00").toISOString()
    );
    assert.equal(payload.endDate, new Date("2026-12-10T18:00").toISOString());
    assert.equal(payload.submissionDeadline, null);
  });

  test("falls back to existingRound defaults when fields are omitted", () => {
    const payload = buildRoundPayload(
      { name: "Edited" },
      {
        roundType: "finals",
        status: "completed",
        scoringMode: "accumulative",
        autoAdvanceThreshold: 82.5,
        isPublic: false,
      }
    );

    assert.equal(payload.roundType, "finals");
    assert.equal(payload.status, "completed");
    assert.equal(payload.scoringMode, "accumulative");
    assert.equal(payload.autoAdvanceThreshold, 82.5);
    assert.equal(payload.isPublic, false);
  });
});

describe("canAdvanceRound", () => {
  test("allows active and completed rounds", () => {
    assert.deepEqual(canAdvanceRound({ _id: "r1", status: "active" }), {
      eligible: true,
      reason: "",
    });
    assert.deepEqual(canAdvanceRound({ _id: "r2", status: "completed" }), {
      eligible: true,
      reason: "",
    });
  });

  test("blocks upcoming, cancelled, and unknown statuses with descriptive reason", () => {
    for (const status of ["upcoming", "cancelled", "draft"]) {
      const res = canAdvanceRound({ _id: "r1", status });
      assert.equal(res.eligible, false);
      assert.match(res.reason, new RegExp(status));
      assert.match(res.reason, /active or completed/i);
    }
  });

  test("blocks missing round or missing status", () => {
    for (const input of [null, undefined, {}, { _id: "r1" }, "active"]) {
      const res = canAdvanceRound(input);
      assert.deepEqual(res, {
        eligible: false,
        reason: "Round details are unavailable.",
      });
    }
  });
});

describe("getAdvanceConfirmationSummary", () => {
  test("includes mode, threshold, override preservation, and no next-round auto-creation messaging", () => {
    const accumulativeSummary = getAdvanceConfirmationSummary({
      name: "Semi Finals",
      scoringMode: "accumulative",
      autoAdvanceThreshold: 82.5,
    });

    assert.equal(accumulativeSummary.title, 'Advance "Semi Finals"?');
    assert.match(
      accumulativeSummary.body,
      /Accumulative \(Cumulative Average\)/
    );
    assert.match(accumulativeSummary.body, />= 82\.5%/);
    assert.equal(accumulativeSummary.bullets.length, 4);
    assert.match(accumulativeSummary.bullets[0], /Accumulative/);
    assert.match(accumulativeSummary.bullets[1], />= 82\.5%/);
    assert.match(
      accumulativeSummary.bullets[2],
      /Manual Overrides Preserved/i
    );
    assert.match(
      accumulativeSummary.bullets[3],
      /does not automatically create submissions for the next round/i
    );
  });

  test("preserves threshold 0 and falls back gracefully for missing name, unknown mode, or invalid threshold", () => {
    const zeroThreshold = getAdvanceConfirmationSummary({
      name: "Qualifier",
      scoringMode: "elimination",
      autoAdvanceThreshold: 0,
    });
    assert.match(zeroThreshold.body, /Elimination \(Current Round\)/);
    assert.match(zeroThreshold.body, />= 0%/);
    assert.match(zeroThreshold.bullets[1], /0% or higher/);

    const fallbackSummary = getAdvanceConfirmationSummary({
      name: "   ",
      scoringMode: "unknown",
      autoAdvanceThreshold: 150,
    });
    assert.equal(fallbackSummary.title, 'Advance "this round"?');
    assert.match(fallbackSummary.body, /Elimination \(Current Round\)/);
    assert.match(fallbackSummary.body, />= 75%/);
  });
});

describe("formatAdvancementResult", () => {
  test("normalizes counts, mode, threshold, idempotentReplay, and decisions list", () => {
    const formatted = formatAdvancementResult({
      advancementId: "adv-123",
      roundId: "round-1",
      round: { _id: "round-1", status: "completed" },
      idempotentReplay: true,
      scoringMode: "accumulative",
      threshold: 0,
      totalSubmissions: 4,
      qualifiedCount: 1,
      eliminatedCount: 1,
      skippedCount: 1,
      preservedOverrideCount: 1,
      updatedCount: 2,
      actor: "user-99",
      executedAt: "2026-12-10T19:00:00.000Z",
      decisions: [
        {
          submissionId: "sub-zero",
          participantId: "part-1",
          registrationId: "reg-1",
          effectiveScore: 0,
          scoringMode: "accumulative",
          threshold: 0,
          outcome: "qualified",
          reason: "Cumulative average 0% meets >= 0% threshold.",
          scoreSource: "ai_screening",
          scoreTimestamp: "2026-12-10T18:30:00.000Z",
          roundScores: [
            { roundId: "r0", roundOrder: 1, score: 0 },
            { roundId: "round-1", roundOrder: 2, score: 0 },
          ],
          previousStatus: "under_review",
          nextStatus: "shortlisted",
          manualOverridePreserved: false,
          decidedAt: "2026-12-10T19:00:00.000Z",
        },
        {
          submissionId: "sub-null",
          participantId: "part-2",
          effectiveScore: null,
          outcome: "skipped",
          reason: "No completed AI or judge score available.",
          scoreSource: "none",
          previousStatus: "submitted",
          nextStatus: "submitted",
        },
        {
          submissionId: "sub-override",
          participantId: "part-3",
          effectiveScore: 40,
          outcome: "preserved_override",
          reason: "Existing manual shortlist decision preserved.",
          scoreSource: "judge_override",
          previousStatus: "shortlisted",
          nextStatus: "shortlisted",
          manualOverridePreserved: true,
        },
      ],
    });

    assert.equal(formatted.advancementId, "adv-123");
    assert.equal(formatted.roundId, "round-1");
    assert.equal(formatted.idempotentReplay, true);
    assert.equal(formatted.scoringMode, "accumulative");
    assert.equal(formatted.threshold, 0);
    assert.equal(formatted.totalSubmissions, 4);
    assert.equal(formatted.qualifiedCount, 1);
    assert.equal(formatted.eliminatedCount, 1);
    assert.equal(formatted.skippedCount, 1);
    assert.equal(formatted.preservedOverrideCount, 1);
    assert.equal(formatted.updatedCount, 2);
    assert.equal(formatted.decisions.length, 3);

    const [zeroDecision, nullDecision, overrideDecision] = formatted.decisions;
    assert.equal(zeroDecision.effectiveScore, 0);
    assert.equal(zeroDecision.threshold, 0);
    assert.equal(zeroDecision.roundScores.length, 2);
    assert.equal(zeroDecision.registrationId, "reg-1");

    assert.equal(nullDecision.effectiveScore, null);
    assert.deepEqual(nullDecision.roundScores, []);
    assert.equal(nullDecision.registrationId, null);

    assert.equal(overrideDecision.outcome, "preserved_override");
    assert.equal(overrideDecision.manualOverridePreserved, true);
    assert.equal(overrideDecision.previousStatus, "shortlisted");
    assert.equal(overrideDecision.nextStatus, "shortlisted");
  });

  test("falls back safely when fields are missing, negative, or payload is null", () => {
    const empty = formatAdvancementResult(null);
    assert.deepEqual(empty, {
      advancementId: null,
      roundId: null,
      round: null,
      idempotentReplay: false,
      scoringMode: "elimination",
      threshold: 75,
      totalSubmissions: 0,
      qualifiedCount: 0,
      eliminatedCount: 0,
      skippedCount: 0,
      preservedOverrideCount: 0,
      updatedCount: 0,
      actor: null,
      executedAt: null,
      decisions: [],
    });

    const fromRoundFallback = formatAdvancementResult({
      round: {
        _id: "r-fallback",
        scoringMode: "accumulative",
        autoAdvanceThreshold: 60,
      },
      qualifiedCount: -3,
      decisions: [null, { submissionId: 101 }],
    });

    assert.equal(fromRoundFallback.roundId, "r-fallback");
    assert.equal(fromRoundFallback.scoringMode, "accumulative");
    assert.equal(fromRoundFallback.threshold, 60);
    assert.equal(fromRoundFallback.qualifiedCount, 0);
    assert.equal(fromRoundFallback.totalSubmissions, 1);
    assert.equal(fromRoundFallback.decisions[0].submissionId, "101");
    assert.equal(fromRoundFallback.decisions[0].outcome, "skipped");
  });
});

describe("extractAdvancementError", () => {
  test("parses 409 response message and deduplicates blockingIds from errors array", () => {
    const err = {
      response: {
        status: 409,
        data: {
          message:
            "Round advancement blocked: pending screening evaluations found.",
          errors: [
            { submissionId: "sub-1", reason: "Pending AI screening" },
            { submissionId: " sub-2 " },
            { submissionId: "sub-1" },
            "sub-3",
            "sub-2",
            { submissionId: 404 },
            { submissionId: null },
            { submissionId: "   " },
            "",
          ],
        },
      },
    };

    assert.deepEqual(extractAdvancementError(err), {
      message:
        "Round advancement blocked: pending screening evaluations found.",
      blockingIds: ["sub-1", "sub-2", "sub-3", "404"],
    });
  });

  test("handles top-level errors array, generic HTTP errors, network errors, and fallback", () => {
    assert.deepEqual(
      extractAdvancementError({
        message: "Conflict",
        errors: [{ submissionId: "s-a" }, "s-a", "s-b"],
      }),
      {
        message: "Conflict",
        blockingIds: ["s-a", "s-b"],
      }
    );

    assert.deepEqual(
      extractAdvancementError({
        response: {
          status: 500,
          data: { message: "Internal server error" },
        },
      }),
      {
        message: "Internal server error",
        blockingIds: [],
      }
    );

    assert.deepEqual(extractAdvancementError(new Error("Network Error")), {
      message: "Network Error",
      blockingIds: [],
    });

    assert.deepEqual(
      extractAdvancementError(
        { response: { data: { message: "   " } } },
        "Custom fallback."
      ),
      {
        message: "Custom fallback.",
        blockingIds: [],
      }
    );

    assert.deepEqual(extractAdvancementError(null), {
      message: "Failed to advance round.",
      blockingIds: [],
    });
  });
});
