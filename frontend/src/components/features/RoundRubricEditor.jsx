import React, { useId, useRef } from "react";
import {
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  AlertCircle,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import {
  ROUND_RUBRIC_TARGET_TOTAL_WEIGHT,
  ROUND_RUBRIC_WEIGHT_TOLERANCE,
  ROUND_RUBRIC_MAX_NAME_LENGTH,
  ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH,
  createEmptyCriterion,
  reorderRoundRubrics,
  calculateRoundRubricTotalWeight,
} from "../../utils/roundRubrics";

const RoundRubricEditor = ({
  rubrics = [],
  onChange,
  errors = {},
  disabled = false,
}) => {
  const baseId = useId();
  const safeRubrics = Array.isArray(rubrics) ? rubrics : [];

  // Keep React row keys in a ref so we never pollute rubric data objects.
  const rowKeysRef = useRef([]);
  const nextKeyIdRef = useRef(1);
  const allocateKey = () => `criterion-${nextKeyIdRef.current++}`;

  if (rowKeysRef.current.length !== safeRubrics.length) {
    const nextKeys = rowKeysRef.current.slice(0, safeRubrics.length);
    while (nextKeys.length < safeRubrics.length) {
      nextKeys.push(allocateKey());
    }
    rowKeysRef.current = nextKeys;
  }

  const totalWeight = calculateRoundRubricTotalWeight(safeRubrics);
  const isTotalInRange =
    Math.abs(totalWeight - ROUND_RUBRIC_TARGET_TOTAL_WEIGHT) <=
    ROUND_RUBRIC_WEIGHT_TOLERANCE;
  const rubricError = errors?.rubrics;
  const rubricErrorId = `${baseId}-rubrics-error`;

  const emitChange = (nextRubrics) => {
    if (typeof onChange === "function") {
      onChange(nextRubrics);
    }
  };

  const handleAddCriterion = () => {
    if (disabled) return;
    rowKeysRef.current = [...rowKeysRef.current, allocateKey()];
    emitChange([...safeRubrics, createEmptyCriterion()]);
  };

  const handleClearRubrics = () => {
    if (disabled) return;
    rowKeysRef.current = [];
    emitChange([]);
  };

  const handleRemoveCriterion = (index) => {
    if (disabled) return;
    rowKeysRef.current = rowKeysRef.current.filter((_, idx) => idx !== index);
    emitChange(safeRubrics.filter((_, idx) => idx !== index));
  };

  const handleMoveCriterion = (fromIndex, toIndex) => {
    if (disabled) return;
    if (toIndex < 0 || toIndex >= safeRubrics.length || fromIndex === toIndex) {
      return;
    }
    rowKeysRef.current = reorderRoundRubrics(
      rowKeysRef.current,
      fromIndex,
      toIndex
    );
    emitChange(reorderRoundRubrics(safeRubrics, fromIndex, toIndex));
  };

  const handleFieldChange = (index, field, value) => {
    if (disabled) return;
    const nextRubrics = safeRubrics.map((item, idx) =>
      idx === index ? { ...item, [field]: value } : item
    );
    emitChange(nextRubrics);
  };

  return (
    <div
      className="rounded-xl border border-white/10 bg-slate-950/50 p-4 space-y-4"
      aria-describedby={rubricError ? rubricErrorId : undefined}
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-cyan-400" />
            <h5 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Custom Round Rubric (Optional)
            </h5>
          </div>
          <p className="text-xs text-slate-400">
            Override the event or default rubric for this round. Weights must
            total {ROUND_RUBRIC_TARGET_TOTAL_WEIGHT}% (±
            {ROUND_RUBRIC_WEIGHT_TOLERANCE}%).
          </p>
        </div>

        {safeRubrics.length > 0 ? (
          <div
            className={`inline-flex items-center gap-1.5 self-start sm:self-auto px-3 py-1 rounded-full border text-xs font-bold ${
              isTotalInRange
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-rose-500/30 bg-rose-500/10 text-rose-300"
            }`}
            aria-live="polite"
          >
            <span>Total Weight: {totalWeight}%</span>
          </div>
        ) : (
          <span className="inline-flex items-center self-start sm:self-auto px-2.5 py-1 rounded-full border border-slate-700 bg-slate-900/80 text-[11px] font-medium text-slate-400">
            Using Event / Default Rubric
          </span>
        )}
      </div>

      {safeRubrics.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 bg-slate-900/40 p-4 text-xs text-slate-400 leading-relaxed">
          No custom round rubric is configured. Evaluations for this round will
          fall back to the event-level evaluation criteria or the default
          platform rubric.
        </div>
      ) : (
        <div className="space-y-3">
          {safeRubrics.map((criterion, index) => {
            const rowKey = rowKeysRef.current[index] || `criterion-fallback-${index}`;
            const nameId = `${baseId}-criterion-${index}-name`;
            const weightId = `${baseId}-criterion-${index}-weight`;
            const descId = `${baseId}-criterion-${index}-description`;
            const nameErrorId = `${nameId}-error`;
            const weightErrorId = `${weightId}-error`;
            const descErrorId = `${descId}-error`;

            const nameError = errors?.[`rubrics.${index}.name`];
            const weightError = errors?.[`rubrics.${index}.weight`];
            const descError = errors?.[`rubrics.${index}.description`];

            return (
              <div
                key={rowKey}
                className="rounded-xl border border-white/10 bg-slate-900/70 p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                    Criterion {index + 1}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleMoveCriterion(index, index - 1)}
                      disabled={disabled || index === 0}
                      aria-label={`Move criterion ${index + 1} up`}
                      title="Move up"
                      className="p-1.5 rounded-lg border border-white/10 bg-slate-950/60 text-slate-300 hover:text-white hover:border-cyan-400/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveCriterion(index, index + 1)}
                      disabled={disabled || index === safeRubrics.length - 1}
                      aria-label={`Move criterion ${index + 1} down`}
                      title="Move down"
                      className="p-1.5 rounded-lg border border-white/10 bg-slate-950/60 text-slate-300 hover:text-white hover:border-cyan-400/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveCriterion(index)}
                      disabled={disabled}
                      aria-label={`Remove criterion ${index + 1}`}
                      title="Remove criterion"
                      className="p-1.5 rounded-lg border border-rose-500/20 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label
                      htmlFor={nameId}
                      className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400"
                    >
                      Criterion Name *
                    </label>
                    <input
                      id={nameId}
                      type="text"
                      value={criterion?.name ?? ""}
                      onChange={(e) =>
                        handleFieldChange(index, "name", e.target.value)
                      }
                      disabled={disabled}
                      placeholder={`e.g. Technical Execution (max ${ROUND_RUBRIC_MAX_NAME_LENGTH} chars)`}
                      aria-invalid={Boolean(nameError)}
                      aria-describedby={nameError ? nameErrorId : undefined}
                      className={`w-full rounded-xl bg-slate-950 border px-3.5 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 disabled:opacity-50 ${
                        nameError
                          ? "border-rose-500/70 focus:ring-rose-500/40"
                          : "border-white/10 focus:ring-cyan-400/40"
                      }`}
                    />
                    {nameError && (
                      <p
                        id={nameErrorId}
                        role="alert"
                        className="text-xs text-rose-400"
                      >
                        {nameError}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={weightId}
                      className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400"
                    >
                      Weight (%) *
                    </label>
                    <input
                      id={weightId}
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      value={criterion?.weight ?? ""}
                      onChange={(e) =>
                        handleFieldChange(index, "weight", e.target.value)
                      }
                      disabled={disabled}
                      placeholder="0 - 100"
                      aria-invalid={Boolean(weightError)}
                      aria-describedby={weightError ? weightErrorId : undefined}
                      className={`w-full rounded-xl bg-slate-950 border px-3.5 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 disabled:opacity-50 ${
                        weightError
                          ? "border-rose-500/70 focus:ring-rose-500/40"
                          : "border-white/10 focus:ring-cyan-400/40"
                      }`}
                    />
                    {weightError && (
                      <p
                        id={weightErrorId}
                        role="alert"
                        className="text-xs text-rose-400"
                      >
                        {weightError}
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor={descId}
                    className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400"
                  >
                    Description
                  </label>
                  <input
                    id={descId}
                    type="text"
                    value={criterion?.description ?? ""}
                    onChange={(e) =>
                      handleFieldChange(index, "description", e.target.value)
                    }
                    disabled={disabled}
                    placeholder={`Optional judging guidance (max ${ROUND_RUBRIC_MAX_DESCRIPTION_LENGTH} chars)`}
                    aria-invalid={Boolean(descError)}
                    aria-describedby={descError ? descErrorId : undefined}
                    className={`w-full rounded-xl bg-slate-950 border px-3.5 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 disabled:opacity-50 ${
                      descError
                        ? "border-rose-500/70 focus:ring-rose-500/40"
                        : "border-white/10 focus:ring-cyan-400/40"
                    }`}
                  />
                  {descError && (
                    <p
                      id={descErrorId}
                      role="alert"
                      className="text-xs text-rose-400"
                    >
                      {descError}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {rubricError && (
        <div
          id={rubricErrorId}
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300 flex items-center gap-2"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{rubricError}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick={handleAddCriterion}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/20 text-xs font-bold text-cyan-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Add Criterion</span>
        </button>

        {safeRubrics.length > 0 && (
          <button
            type="button"
            onClick={handleClearRubrics}
            disabled={disabled}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-xs font-semibold text-slate-300 hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Clear Custom Rubric</span>
          </button>
        )}
      </div>
    </div>
  );
};

export default RoundRubricEditor;
