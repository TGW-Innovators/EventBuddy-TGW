import React, { useState, useEffect, useId, useRef } from "react";
import api from "../../services/api";
import { toast } from "react-hot-toast";
import {
  Plus,
  Trash2,
  Edit3,
  CheckCircle,
  Clock,
  AlertTriangle,
  Save,
  X,
  FastForward,
  Loader2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import StatusBadge from "../ui/StatusBadge";
import RoundRubricEditor from "./RoundRubricEditor";
import { RoundSettingsBadges, RoundSettingsFields } from "./RoundSettings";
import { manageModalFocus } from "../ui/modalFocus";
import { formatRoundDateInputs } from "../../utils/roundDateInputs";
import { normalizeRoundSettings } from "../../utils/roundSettings";
import {
  DEFAULT_ROUND_SUBMISSION_REQUIREMENTS,
  SUBMISSION_REQUIREMENT_OPTIONS,
  normalizeRoundSubmissionRequirements,
} from "../../utils/roundRequirements.js";
import {
  calculateRoundRubricTotalWeight,
  cloneRoundRubrics,
  mapRoundRubricServerErrors,
  serializeRoundRubricsPayload,
  validateRoundRubrics,
} from "../../utils/roundRubrics";
import {
  SCORING_MODE_OPTIONS,
  getScoringModeOption,
  validateRoundConfig,
  buildRoundPayload,
  canAdvanceRound,
  getAdvanceConfirmationSummary,
  formatAdvancementResult,
  extractAdvancementError,
} from "../../utils/roundProgression";

const ROUND_TYPES = ["online", "offline", "hybrid", "shortlist", "finals", "other"];
const ROUND_STATUSES = ["upcoming", "active", "completed", "cancelled"];

const OUTCOME_BADGE_STYLES = {
  qualified: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
  eliminated: "bg-red-500/10 text-red-300 border-red-500/25",
  skipped: "bg-amber-500/10 text-amber-300 border-amber-500/25",
  preserved_override: "bg-violet-500/10 text-violet-300 border-violet-500/25",
};

const OUTCOME_LABELS = {
  qualified: "Qualified",
  eliminated: "Eliminated",
  skipped: "Skipped",
  preserved_override: "Preserved Override",
};

const formatScoreDisplay = (score) => {
  if (typeof score !== "number" || !Number.isFinite(score)) return "N/A";
  const rounded = Number(score.toFixed(2));
  return `${rounded}%`;
};

const AdvanceConfirmDialog = ({ round, advancing, onConfirm, onCancel }) => {
  const dialogRef = useRef(null);
  const advancingRef = useRef(advancing);
  const onCancelRef = useRef(onCancel);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    advancingRef.current = advancing;
  }, [advancing]);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const dialogEl = dialogRef.current;
    if (!dialogEl) return undefined;
    return manageModalFocus(dialogEl, () => {
      if (!advancingRef.current) {
        onCancelRef.current?.();
      }
    });
  }, []);

  const summary = getAdvanceConfirmationSummary(round);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      tabIndex={-1}
      className="mt-4 rounded-xl border border-amber-500/30 bg-slate-950/90 p-4 space-y-3 shadow-lg focus:outline-none"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
          <h5 id={titleId} className="text-xs font-extrabold text-white">
            {summary.title}
          </h5>
        </div>
        <button
          type="button"
          onClick={onCancel}
          disabled={advancing}
          aria-label="Close advancement confirmation dialog"
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <p id={bodyId} className="text-xs text-slate-300 leading-relaxed">
        {summary.body}
      </p>

      <ul className="space-y-1.5 text-[11px] text-slate-400 list-disc pl-4">
        {summary.bullets.map((bullet, idx) => (
          <li key={idx} className="leading-relaxed">
            {bullet}
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => onConfirm(round)}
          disabled={advancing}
          aria-disabled={advancing}
          className="btn-primary px-4 py-1.5 text-xs font-bold flex items-center gap-1.5 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {advancing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Advancing...</span>
            </>
          ) : (
            <>
              <FastForward className="h-3.5 w-3.5" />
              <span>Confirm &amp; Advance</span>
            </>
          )}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={advancing}
          className="px-4 py-1.5 bg-white/[0.03] hover:bg-white/[0.08] border border-white/10 rounded-xl text-xs font-bold text-slate-300 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed transition-all"
        >
          Cancel
        </button>
      </div>
    </div>
  );
};

const ProgressionResultsPanel = ({ result, onDismiss }) => {
  const [decisionsExpanded, setDecisionsExpanded] = useState(true);
  const modeLabel = getScoringModeOption(result.scoringMode).label;

  return (
    <div
      aria-label="Round progression results"
      className="mt-4 rounded-xl border border-emerald-500/20 bg-slate-950/70 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <h5 className="text-xs font-extrabold text-white">
              Progression Results
            </h5>
            {result.idempotentReplay && (
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border border-blue-500/30 bg-blue-500/10 text-blue-300">
                Idempotent Replay
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-400">
            {modeLabel} · Threshold &gt;= {result.threshold}% · Updated{" "}
            {result.updatedCount} of {result.totalSubmissions} submission
            {result.totalSubmissions === 1 ? "" : "s"}
          </p>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss progression results"
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
            Qualified
          </p>
          <p className="text-base font-black text-white font-mono">
            {result.qualifiedCount}
          </p>
        </div>
        <div className="rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-red-400">
            Eliminated
          </p>
          <p className="text-base font-black text-white font-mono">
            {result.eliminatedCount}
          </p>
        </div>
        <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-amber-400">
            Skipped
          </p>
          <p className="text-base font-black text-white font-mono">
            {result.skippedCount}
          </p>
        </div>
        <div className="rounded-lg border border-violet-500/20 bg-violet-500/5 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-violet-400">
            Preserved Overrides
          </p>
          <p className="text-base font-black text-white font-mono">
            {result.preservedOverrideCount}
          </p>
        </div>
      </div>

      <div className="border-t border-white/5 pt-2">
        <button
          type="button"
          onClick={() => setDecisionsExpanded((prev) => !prev)}
          aria-expanded={decisionsExpanded}
          className="w-full flex items-center justify-between text-xs font-bold text-slate-300 hover:text-white py-1 transition-colors"
        >
          <span>
            Per-Submission Decisions ({result.decisions.length})
          </span>
          {decisionsExpanded ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        {decisionsExpanded && (
          <div className="mt-2 max-h-72 overflow-y-auto space-y-2 pr-1">
            {result.decisions.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                No submissions were evaluated for this round.
              </p>
            ) : (
              result.decisions.map((decision, idx) => {
                const outcomeStyle =
                  OUTCOME_BADGE_STYLES[decision.outcome] ||
                  "bg-white/5 text-slate-300 border-white/10";
                const outcomeLabel =
                  OUTCOME_LABELS[decision.outcome] || decision.outcome;

                return (
                  <div
                    key={decision.submissionId || idx}
                    className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5 space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-mono text-slate-200">
                          {decision.submissionId || "Unknown submission"}
                        </span>
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${outcomeStyle}`}
                        >
                          {outcomeLabel}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                        <span className="text-slate-300">
                          Score: {formatScoreDisplay(decision.effectiveScore)}
                        </span>
                        <span className="text-slate-500">
                          {decision.previousStatus || "—"} →{" "}
                          {decision.nextStatus || "—"}
                        </span>
                      </div>
                    </div>
                    {decision.reason && (
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        {decision.reason}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const RoundCard = ({
  round,
  onEdit,
  onDelete,
  isOrganizer,
  isConfirmOpen,
  isAdvancing,
  advancementResult,
  advancementError,
  onRequestAdvance,
  onConfirmAdvance,
  onCancelAdvance,
  onRetryAdvance,
  onDismissResult,
  onDismissError,
}) => {
  const typeColors = {
    online: "text-emerald-400 border-emerald-500/20 bg-emerald-500/5",
    offline: "text-amber-400 border-amber-500/20 bg-amber-500/5",
    hybrid: "text-blue-400 border-blue-500/20 bg-blue-500/5",
    shortlist: "text-violet-400 border-violet-500/20 bg-violet-500/5",
    finals: "text-yellow-400 border-yellow-500/20 bg-yellow-500/5",
    other: "text-slate-400 border-slate-500/20 bg-slate-500/5",
  };

  const scoringMode = round.scoringMode || "elimination";
  const threshold = round.autoAdvanceThreshold ?? 75;
  const scoringModeBadgeClass =
    scoringMode === "accumulative"
      ? "bg-cyan-500/10 text-cyan-300 border-cyan-500/25"
      : "bg-indigo-500/10 text-indigo-300 border-indigo-500/25";
  const scoringModeLabel =
    scoringMode === "accumulative" ? "Accumulative" : "Elimination";

  const advanceEligibility = canAdvanceRound(round);
  const advanceDisabled = !advanceEligibility.eligible || isAdvancing;

  const formatDate = (d) =>
    d
      ? new Date(d).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : "TBD";

  return (
    <div className="glass-card border border-white/10 p-5 hover:border-white/20 transition-all duration-200">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-black text-slate-500 font-mono">
            #{round.order}
          </span>
          <h4 className="text-sm font-bold text-white">{round.name}</h4>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${scoringModeBadgeClass}`}
          >
            {scoringModeLabel}
          </span>
          <span className="text-[10px] font-bold font-mono px-2 py-0.5 rounded-full border border-white/10 bg-white/[0.04] text-slate-300">
            Threshold &gt;= {threshold}%
          </span>
          <span
            className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${typeColors[round.roundType] || typeColors.other}`}
          >
            {round.roundType}
          </span>
          <StatusBadge status={round.status} />
        </div>
      </div>

      {round.description && (
        <p className="text-xs text-slate-400 leading-relaxed mb-3">
          {round.description}
        </p>
      )}

      {round.submissionRequirements && (
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mr-1">
            Required:
          </span>
          {SUBMISSION_REQUIREMENT_OPTIONS.some((opt) => round.submissionRequirements[opt.key]) ? (
            SUBMISSION_REQUIREMENT_OPTIONS.filter((opt) => round.submissionRequirements[opt.key]).map((opt) => (
              <span
                key={opt.key}
                className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-primary/10 text-primary border border-primary/20"
              >
                {opt.label}
              </span>
            ))
          ) : (
            <span className="text-[10px] text-slate-500">None</span>
          )}
        </div>
      )}

      {isOrganizer && <RoundSettingsBadges round={round} />}

      <div className="flex flex-wrap gap-4 text-[10px] text-slate-500 font-mono mb-4 border-t border-white/5 pt-3">
        <span className="flex items-center gap-1">
          <Clock className="h-3 w-3" /> Start: {formatDate(round.startDate)}
        </span>
        <span className="flex items-center gap-1">
          <CheckCircle className="h-3 w-3" /> End: {formatDate(round.endDate)}
        </span>
        {round.submissionDeadline && (
          <span className="flex items-center gap-1 text-amber-500">
            <AlertTriangle className="h-3 w-3" /> Deadline:{" "}
            {formatDate(round.submissionDeadline)}
          </span>
        )}
      </div>

      {Array.isArray(round.rubrics) && round.rubrics.length > 0 ? (
        <div className="mb-4 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-cyan-300">
              <SlidersHorizontal className="h-3 w-3" />
              Custom Rubric ({round.rubrics.length}{" "}
              {round.rubrics.length === 1 ? "criterion" : "criteria"})
            </span>
            <span className="font-mono font-semibold text-emerald-300">
              {calculateRoundRubricTotalWeight(round.rubrics)}% total
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {round.rubrics.map((criterion, idx) => (
              <span
                key={`${criterion.name}-${idx}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-white/10 bg-slate-900/70 text-[11px] text-slate-200"
              >
                <span className="font-medium">{criterion.name}</span>
                <span className="text-cyan-300 font-mono">{criterion.weight}%</span>
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div className="mb-4">
          <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-white/10 bg-white/[0.02] text-[10px] font-medium text-slate-400">
            Rubric: Event / Default Fallback
          </span>
        </div>
      )}

      {isOrganizer && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onEdit(round)}
              className="p-1.5 bg-white/[0.03] hover:bg-white/[0.08] border border-white/10 rounded-lg text-slate-300 hover:text-white transition-all"
              title="Edit round"
              aria-label={`Edit ${round.name}`}
            >
              <Edit3 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onDelete(round._id)}
              className="p-1.5 bg-red-500/5 hover:bg-red-500/15 border border-red-500/20 rounded-lg text-red-400 hover:text-red-300 transition-all"
              title="Delete round"
              aria-label={`Delete ${round.name}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onRequestAdvance(round._id)}
              disabled={advanceDisabled}
              aria-disabled={advanceDisabled}
              title={
                !advanceEligibility.eligible
                  ? advanceEligibility.reason
                  : isAdvancing
                    ? "Round advancement is in progress."
                    : `Advance submissions for ${round.name}`
              }
              className="ml-auto px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/10 hover:bg-primary/20 text-xs font-bold text-primary-light hover:text-white flex items-center gap-1.5 transition-all disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-primary/10"
            >
              {isAdvancing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Advancing...</span>
                </>
              ) : (
                <>
                  <FastForward className="h-3.5 w-3.5" />
                  <span>Advance Round</span>
                </>
              )}
            </button>
          </div>

          {!advanceEligibility.eligible && (
            <p className="text-[11px] text-slate-500">
              {advanceEligibility.reason}
            </p>
          )}
        </div>
      )}

      {isOrganizer && isConfirmOpen && (
        <AdvanceConfirmDialog
          round={round}
          advancing={isAdvancing}
          onConfirm={onConfirmAdvance}
          onCancel={onCancelAdvance}
        />
      )}

      {isOrganizer && advancementError && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 space-y-2"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-xs font-bold text-red-200">
                  {advancementError.message}
                </p>
                {advancementError.blockingIds.length > 0 && (
                  <p className="text-[11px] font-mono text-red-300/90 break-all">
                    Blocking submissions:{" "}
                    {advancementError.blockingIds.join(", ")}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onDismissError(round._id)}
              aria-label="Dismiss advancement error"
              className="p-1 rounded-lg text-red-300 hover:text-white hover:bg-red-500/20 transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onRetryAdvance(round)}
              disabled={isAdvancing}
              className="px-3 py-1 rounded-lg border border-red-400/30 bg-red-500/15 hover:bg-red-500/25 text-[11px] font-bold text-red-100 flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <RefreshCw
                className={`h-3 w-3 ${isAdvancing ? "animate-spin" : ""}`}
              />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}

      {isOrganizer && advancementResult && (
        <ProgressionResultsPanel
          result={advancementResult}
          onDismiss={() => onDismissResult(round._id)}
        />
      )}
    </div>
  );
};

const roundFormValues = (round) => ({
  ...round,
  name: round.name ?? "",
  description: round.description ?? "",
  order: round.order ?? "",
  scoringMode: round.scoringMode || "elimination",
  autoAdvanceThreshold: round.autoAdvanceThreshold ?? 75,
  rubrics: cloneRoundRubrics(round.rubrics || []),
  ...normalizeRoundSettings(round),
  ...formatRoundDateInputs(round),
  submissionRequirements: normalizeRoundSubmissionRequirements(
    round.submissionRequirements
  ),
});

const RoundForm = ({
  initial,
  onSave,
  onCancel,
  saving,
  serverErrors = {},
  onClearServerErrors,
}) => {
  const idPrefix = useId();
  const fieldId = (name) => `${idPrefix}-${name}`;

  const [form, setForm] = useState(() =>
    initial
      ? {
          ...roundFormValues(initial),
          submissionRequirements: normalizeRoundSubmissionRequirements(
            initial.submissionRequirements
          ),
        }
      : {
          name: "",
          description: "",
          roundType: "online",
          order: "",
          startDate: "",
          endDate: "",
          submissionDeadline: "",
          maxParticipants: "",
          status: "upcoming",
          isPublic: true,
          scoringMode: "elimination",
          autoAdvanceThreshold: 75,
          rubrics: [],
          ...normalizeRoundSettings(),
          submissionRequirements: { ...DEFAULT_ROUND_SUBMISSION_REQUIREMENTS },
        }
  );
  const [fieldErrors, setFieldErrors] = useState({});
  const [rubricErrors, setRubricErrors] = useState({});
  const [hasSubmitted, setHasSubmitted] = useState(false);

  useEffect(() => {
    if (serverErrors && Object.keys(serverErrors).length > 0) {
      setRubricErrors(serverErrors);
      setHasSubmitted(true);
    }
  }, [serverErrors]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setForm((prev) => ({ ...prev, [name]: type === "checkbox" ? checked : value }));
    setFieldErrors((prev) => {
      if (!prev || Object.keys(prev).length === 0) return prev;
      const next = { ...prev };
      delete next[name];
      if (name === "startDate" || name === "endDate") {
        delete next.endDate;
        delete next.submissionDeadline;
      }
      if (name === "submissionDeadline") {
        delete next.submissionDeadline;
      }
      return next;
    });
  };

  const handleRequirementToggle = (key) => {
    setForm((prev) => ({
      ...prev,
      submissionRequirements: {
        ...normalizeRoundSubmissionRequirements(prev.submissionRequirements),
        [key]: !prev.submissionRequirements?.[key],
      },
    }));
  };

  const handleRubricsChange = (nextRubrics) => {
    setForm((prev) => ({ ...prev, rubrics: nextRubrics }));
    if (onClearServerErrors) onClearServerErrors();
    if (hasSubmitted || Object.keys(rubricErrors).length > 0) {
      const validation = validateRoundRubrics(nextRubrics);
      setRubricErrors(validation.errorsByField);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setHasSubmitted(true);
    const validation = validateRoundConfig(form, initial || {});
    const rubricValidation = validateRoundRubrics(form.rubrics || []);
    setRubricErrors(rubricValidation.errorsByField);

    if (!validation.valid) {
      setFieldErrors(validation.errors);
      toast.error(validation.firstError);
      return;
    }
    setFieldErrors({});

    if (!rubricValidation.valid) {
      toast.error(
        rubricValidation.fieldErrorsList[0]?.message ||
          "Please fix the round rubric errors before saving."
      );
      return;
    }

    onSave(
      {
        ...form,
        rubrics: serializeRoundRubricsPayload(form.rubrics || []),
      },
      validation.resolvedDates
    );
  };

  const selectedModeOption = getScoringModeOption(form.scoringMode);
  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="glass-card border border-primary/20 p-5 space-y-4"
    >
      <h4 className="text-sm font-extrabold text-white">
        {initial ? "Edit Round" : "New Round"}
      </h4>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1">
          <label
            htmlFor={fieldId("name")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Round Name *
          </label>
          <input
            id={fieldId("name")}
            name="name"
            value={form.name ?? ""}
            onChange={handleChange}
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={
              fieldErrors.name ? fieldId("name-error") : undefined
            }
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
            placeholder="e.g. Online Qualifier Round"
          />
          {fieldErrors.name && (
            <p
              id={fieldId("name-error")}
              role="alert"
              className="text-[11px] text-red-400"
            >
              {fieldErrors.name}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("roundType")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Round Type
          </label>
          <select
            id={fieldId("roundType")}
            name="roundType"
            value={form.roundType}
            onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          >
            {ROUND_TYPES.map((t) => (
              <option key={t} value={t}>
                {t.charAt(0).toUpperCase() + t.slice(1)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("order")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Order (Position)
          </label>
          <input
            id={fieldId("order")}
            name="order"
            type="number"
            value={form.order ?? ""}
            onChange={handleChange}
            placeholder="Auto (next order)"
            aria-invalid={Boolean(fieldErrors.order)}
            aria-describedby={
              fieldErrors.order
                ? `${fieldId("order-help")} ${fieldId("order-error")}`
                : fieldId("order-help")
            }
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
          <p
            id={fieldId("order-help")}
            className="text-[11px] text-slate-500 leading-snug"
          >
            Leave blank when adding to auto-assign next sequential order.
          </p>
          {fieldErrors.order && (
            <p
              id={fieldId("order-error")}
              role="alert"
              className="text-[11px] text-red-400"
            >
              {fieldErrors.order}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("status")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Status
          </label>
          <select
            id={fieldId("status")}
            name="status"
            value={form.status}
            onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          >
            {ROUND_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s.charAt(0).toUpperCase() + s.slice(1)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("scoringMode")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Scoring Mode
          </label>
          <select
            id={fieldId("scoringMode")}
            name="scoringMode"
            value={form.scoringMode}
            onChange={handleChange}
            aria-invalid={Boolean(fieldErrors.scoringMode)}
            aria-describedby={
              fieldErrors.scoringMode
                ? `${fieldId("scoringMode-help")} ${fieldId("scoringMode-error")}`
                : fieldId("scoringMode-help")
            }
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          >
            {SCORING_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p
            id={fieldId("scoringMode-help")}
            className="text-[11px] text-slate-500 leading-snug"
          >
            {selectedModeOption.description}
          </p>
          {fieldErrors.scoringMode && (
            <p
              id={fieldId("scoringMode-error")}
              role="alert"
              className="text-[11px] text-red-400"
            >
              {fieldErrors.scoringMode}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("autoAdvanceThreshold")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Auto-Advance Threshold (%)
          </label>
          <input
            id={fieldId("autoAdvanceThreshold")}
            name="autoAdvanceThreshold"
            type="number"
            min="0"
            max="100"
            step="0.5"
            value={form.autoAdvanceThreshold ?? ""}
            onChange={handleChange}
            aria-invalid={Boolean(fieldErrors.autoAdvanceThreshold)}
            aria-describedby={
              fieldErrors.autoAdvanceThreshold
                ? `${fieldId("threshold-help")} ${fieldId("threshold-error")}`
                : fieldId("threshold-help")
            }
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
          <p
            id={fieldId("threshold-help")}
            className="text-[11px] text-slate-500 leading-snug"
          >
            Submissions scoring &gt;= threshold% qualify (0–100, default 75%).
          </p>
          {fieldErrors.autoAdvanceThreshold && (
            <p
              id={fieldId("threshold-error")}
              role="alert"
              className="text-[11px] text-red-400"
            >
              {fieldErrors.autoAdvanceThreshold}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("startDate")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Start Date
          </label>
          <input
            id={fieldId("startDate")}
            name="startDate"
            type="datetime-local"
            value={form.startDate || ""}
            onChange={handleChange}
            aria-invalid={Boolean(fieldErrors.startDate)}
            aria-describedby={
              fieldErrors.startDate ? fieldId("startDate-error") : undefined
            }
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
          {fieldErrors.startDate && (
            <p
              id={fieldId("startDate-error")}
              role="alert"
              className="text-[11px] text-red-400"
            >
              {fieldErrors.startDate}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("endDate")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            End Date
          </label>
          <input
            id={fieldId("endDate")}
            name="endDate"
            type="datetime-local"
            value={form.endDate || ""}
            onChange={handleChange}
            aria-invalid={Boolean(fieldErrors.endDate)}
            aria-describedby={
              fieldErrors.endDate ? fieldId("endDate-error") : undefined
            }
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
          {fieldErrors.endDate && (
            <p
              id={fieldId("endDate-error")}
              role="alert"
              className="text-[11px] text-red-400"
            >
              {fieldErrors.endDate}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("submissionDeadline")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Submission Deadline
          </label>
          <input
            id={fieldId("submissionDeadline")}
            name="submissionDeadline"
            type="datetime-local"
            value={form.submissionDeadline || ""}
            onChange={handleChange}
            aria-invalid={Boolean(fieldErrors.submissionDeadline)}
            aria-describedby={
              fieldErrors.submissionDeadline
                ? fieldId("submissionDeadline-error")
                : undefined
            }
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
          {fieldErrors.submissionDeadline && (
            <p
              id={fieldId("submissionDeadline-error")}
              role="alert"
              className="text-[11px] text-red-400"
            >
              {fieldErrors.submissionDeadline}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={fieldId("maxParticipants")}
            className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
          >
            Max Participants
          </label>
          <input
            id={fieldId("maxParticipants")}
            name="maxParticipants"
            type="number"
            value={form.maxParticipants ?? ""}
            onChange={handleChange}
            placeholder="Leave blank for unlimited"
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
        </div>
      </div>

      <div className="space-y-1">
        <label
          htmlFor={fieldId("description")}
          className="text-[10px] font-bold uppercase tracking-wider text-slate-400"
        >
          Description
        </label>
        <textarea
          id={fieldId("description")}
          name="description"
          value={form.description ?? ""}
          onChange={handleChange}
          rows={2}
          placeholder="Brief description of this round's requirements..."
          className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50 resize-none"
        />
      </div>

      <div className="space-y-2 border-t border-white/5 pt-3">
        <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
          Submission Deliverables Required
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {SUBMISSION_REQUIREMENT_OPTIONS.map(({ key, label }) => (
            <label
              key={key}
              className="flex items-center gap-2 rounded-xl bg-slate-900/70 border border-white/10 px-3 py-2 text-xs text-slate-200 cursor-pointer hover:border-white/20"
            >
              <input
                type="checkbox"
                name={`submissionRequirements.${key}`}
                checked={Boolean(form.submissionRequirements?.[key])}
                onChange={() => handleRequirementToggle(key)}
                className="rounded border-white/20 bg-slate-950 text-primary focus:ring-primary/50"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </div>

      <RoundRubricEditor
        rubrics={form.rubrics}
        onChange={handleRubricsChange}
        errors={rubricErrors}
        disabled={saving}
      />

      <RoundSettingsFields values={form} onChange={handleChange} disabled={saving} />

      <div className="flex gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          className="btn-primary px-5 py-2 text-xs font-bold flex items-center gap-1.5 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <Save className="h-3.5 w-3.5" />
          <span>{saving ? "Saving..." : "Save Round"}</span>
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-5 py-2 bg-white/[0.03] hover:bg-white/[0.07] border border-white/10 rounded-xl text-xs font-bold text-slate-300 hover:text-white transition-all flex items-center gap-1.5"
        >
          <X className="h-3.5 w-3.5" />
          <span>Cancel</span>
        </button>
      </div>
    </form>
  );
};

const RoundManager = ({ eventId, isOrganizer = false }) => {
  const [rounds, setRounds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingRound, setEditingRound] = useState(null);
  const [saving, setSaving] = useState(false);
  const [serverRubricErrors, setServerRubricErrors] = useState({});

  const [confirmRoundId, setConfirmRoundId] = useState(null);
  const [advancingRoundIds, setAdvancingRoundIds] = useState({});
  const [advancementResults, setAdvancementResults] = useState({});
  const [advancementErrors, setAdvancementErrors] = useState({});

  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision(value => value + 1);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setLoadFailed(false);
      try {
        const { data } = await api.get(`/rounds/event/${eventId}`);
        if (!data?.success || !Array.isArray(data.rounds)) throw new Error("Invalid round list");
        if (active) setRounds(data.rounds);
      } catch {
        if (active) setLoadFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, [eventId, revision]);

  const handleSave = async (formData, preResolvedDates = null) => {
    if (!isOrganizer) return;
    const validation = validateRoundConfig(formData, editingRound || {});
    if (!validation.valid) {
      toast.error(validation.firstError);
      return;
    }
    const rubricValidation = validateRoundRubrics(formData.rubrics || []);
    if (!rubricValidation.valid) {
      setServerRubricErrors(rubricValidation.errorsByField);
      toast.error(
        rubricValidation.fieldErrorsList[0]?.message ||
          "Please fix the round rubric errors before saving."
      );
      return;
    }

    const serializedRubrics = serializeRoundRubricsPayload(formData.rubrics || []);
    const payload = {
      ...buildRoundPayload(
        formData,
        editingRound || {},
        preResolvedDates || validation.resolvedDates
      ),
      ...normalizeRoundSettings(formData),
      submissionRequirements: normalizeRoundSubmissionRequirements(
        formData.submissionRequirements
      ),
    };
    // The scheduler or another editor may have changed the round since it was
    // loaded. Only send fields changed in this form so stale values cannot undo that.
    if (editingRound) {
      const initial = roundFormValues(editingRound);
      for (const field of Object.keys(payload)) {
        if (field === "submissionRequirements") {
          const curReqs = normalizeRoundSubmissionRequirements(
            formData.submissionRequirements
          );
          const initReqs = initial.submissionRequirements;
          if (
            SUBMISSION_REQUIREMENT_OPTIONS.every(
              ({ key }) => Boolean(curReqs[key]) === Boolean(initReqs[key])
            )
          ) {
            delete payload[field];
          }
        } else if (formData[field] === initial[field]) {
          delete payload[field];
        }
      }
      if (Array.isArray(editingRound.rubrics) || serializedRubrics.length > 0) {
        payload.rubrics = serializedRubrics;
      }
    } else {
      payload.rubrics = serializedRubrics;
    }
    setServerRubricErrors({});
    setSaving(true);
    try {
      if (editingRound) {
        const res = await api.put(`/rounds/${editingRound._id}`, payload);
        if (res.data?.success) {
          toast.success("Round updated successfully.");
          setRounds((prev) =>
            prev
              .map((r) => (r._id === editingRound._id ? res.data.round : r))
              .sort((a, b) => a.order - b.order)
          );
          setAdvancementErrors((prev) => {
            if (!prev[editingRound._id]) return prev;
            const next = { ...prev };
            delete next[editingRound._id];
            return next;
          });
        }
      } else {
        const res = await api.post(`/rounds/event/${eventId}`, payload);
        if (res.data?.success) {
          toast.success("Round created successfully.");
          setRounds((prev) =>
            [...prev, res.data.round].sort((a, b) => a.order - b.order)
          );
        }
      }
      setShowForm(false);
      setEditingRound(null);
      setServerRubricErrors({});
    } catch (err) {
      const mappedErrors = mapRoundRubricServerErrors(err.response?.data);
      if (Object.keys(mappedErrors).length > 0) {
        setServerRubricErrors(mappedErrors);
      }
      toast.error(err.response?.data?.message || "Failed to save round.");
    }
    setSaving(false);
  };

  const handleDelete = async (roundId) => {
    if (!isOrganizer) return;
    if (!window.confirm("Delete this round?")) return;
    try {
      await api.delete(`/rounds/${roundId}`);
      toast.success("Round deleted.");
      setRounds((prev) => prev.filter((r) => r._id !== roundId));
      if (confirmRoundId === roundId) setConfirmRoundId(null);
    } catch (err) {
      toast.error("Failed to delete round.");
    }
  };

  const handleEdit = (round) => {
    if (!isOrganizer) return;
    setConfirmRoundId(null);
    setEditingRound(round);
    setServerRubricErrors({});
    setShowForm(true);
  };

  const executeAdvance = async (round) => {
    if (!isOrganizer || !round?._id) return;
    const roundId = round._id;
    if (advancingRoundIds[roundId]) return;

    const eligibility = canAdvanceRound(round);
    if (!eligibility.eligible) {
      toast.error(eligibility.reason);
      return;
    }

    setAdvancingRoundIds((prev) => ({ ...prev, [roundId]: true }));
    setAdvancementErrors((prev) => {
      if (!prev[roundId]) return prev;
      const next = { ...prev };
      delete next[roundId];
      return next;
    });

    try {
      const res = await api.post(`/rounds/${roundId}/advance`);
      const formatted = formatAdvancementResult(res.data);

      setAdvancementResults((prev) => ({ ...prev, [roundId]: formatted }));
      if (res.data?.round) {
        setRounds((prev) =>
          prev.map((r) => (r._id === roundId ? { ...r, ...res.data.round } : r))
        );
      }
      setConfirmRoundId(null);
      toast.success(
        formatted.idempotentReplay
          ? "Round progression is already up to date (replayed last result)."
          : "Round advancement completed."
      );
    } catch (err) {
      const parsedError = extractAdvancementError(err);
      setAdvancementErrors((prev) => ({ ...prev, [roundId]: parsedError }));
      setConfirmRoundId(null);
      toast.error(parsedError.message);
    } finally {
      setAdvancingRoundIds((prev) => {
        if (!prev[roundId]) return prev;
        const next = { ...prev };
        delete next[roundId];
        return next;
      });
    }
  };

  const handleDismissResult = (roundId) => {
    setAdvancementResults((prev) => {
      const next = { ...prev };
      delete next[roundId];
      return next;
    });
  };

  const handleDismissError = (roundId) => {
    setAdvancementErrors((prev) => {
      const next = { ...prev };
      delete next[roundId];
      return next;
    });
  };

  return (
    <fieldset aria-label="Event rounds" disabled={saving} className="min-w-0 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-extrabold text-white">Event Rounds</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Structure your event into multiple phases (Online → Shortlist → Finals)
          </p>
        </div>
        {isOrganizer && !showForm && !loadFailed && (
          <button type="button" onClick={reload} disabled={loading || saving}
            className="text-xs text-slate-300 disabled:opacity-50">Refresh</button>
        )}
        {!showForm && isOrganizer && !loadFailed && !loading && (
          <button
            type="button"
            onClick={() => {
              setEditingRound(null);
              setServerRubricErrors({});
              setShowForm(true);
            }}
            className="btn-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Round</span>
          </button>
        )}
      </div>

      {showForm && isOrganizer && (
        <RoundForm
          key={editingRound?._id || "new"}
          initial={editingRound}
          onSave={handleSave}
          onCancel={() => {
            setShowForm(false);
            setEditingRound(null);
            setServerRubricErrors({});
          }}
          saving={saving}
          serverErrors={serverRubricErrors}
          onClearServerErrors={() => setServerRubricErrors({})}
        />
      )}

      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-sm text-rose-300">
          Could not load rounds.{rounds.length > 0 && " Showing the last loaded rounds."}
          <button type="button" onClick={reload} className="font-bold underline">Retry</button>
        </div>
      )}

      {loading && rounds.length === 0 ? (
        <div className="flex justify-center py-8">
          <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      ) : rounds.length === 0 && !loadFailed ? (
        <div className="border border-dashed border-white/10 rounded-xl p-8 text-center bg-white/[0.01]">
          <p className="text-xs text-slate-500">
            No rounds defined yet.
            {isOrganizer
              ? " Add your first round to structure the event timeline."
              : ""}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {rounds.map((round) => (
            <RoundCard
              key={round._id}
              round={round}
              onEdit={handleEdit}
              onDelete={handleDelete}
              isOrganizer={isOrganizer}
              isConfirmOpen={confirmRoundId === round._id}
              isAdvancing={Boolean(advancingRoundIds[round._id])}
              advancementResult={advancementResults[round._id] || null}
              advancementError={advancementErrors[round._id] || null}
              onRequestAdvance={(roundId) => setConfirmRoundId(roundId)}
              onConfirmAdvance={executeAdvance}
              onCancelAdvance={() => setConfirmRoundId(null)}
              onRetryAdvance={executeAdvance}
              onDismissResult={handleDismissResult}
              onDismissError={handleDismissError}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
};

// Reset cached rounds and forms when navigating between events.
export default function EventRounds(props) {
  if (!props.eventId || props.eventId === "undefined") return null;
  return <RoundManager key={props.eventId} {...props} />;
}
