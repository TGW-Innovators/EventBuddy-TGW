import React, { useEffect, useState } from "react";
import formService from "../services/formService";

const numberFormat = new Intl.NumberFormat();

function optionPercentage(count, total) {
  return total ? Math.round((count / total) * 1000) / 10 : 0;
}

export default function FormAnalytics({ form, onClose }) {
  const [state, setState] = useState({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const { _id: formId, __v: version } = form;

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    formService.getFormAnalytics(formId, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ status: "ready", data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });
    // Ignore late results when switching forms, refreshing or leaving the page.
    return () => controller.abort();
  }, [formId, version, revision]);

  const refresh = () => {
    setState({ status: "loading" });
    setRevision((previous) => previous + 1);
  };
  const data = state.data;

  return (
    <section id="form-analytics" aria-labelledby="form-analytics-heading" aria-busy={state.status === "loading"}
      className="glass-card p-6 border border-white/5 bg-slate-900/40 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
        <div className="min-w-0">
          <h3 id="form-analytics-heading" className="font-bold text-slate-100 break-words">Response analytics: {form.title}</h3>
          {form.archivedAt && <p className="text-xs text-slate-400 mt-1">Archived form · retained responses</p>}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={refresh} disabled={state.status === "loading"}
            className="px-3 py-2 border border-white/15 rounded-lg text-xs hover:bg-white/10 disabled:opacity-50">Refresh</button>
          <button type="button" onClick={onClose}
            className="px-3 py-2 border border-white/15 rounded-lg text-xs hover:bg-white/10">Close analytics</button>
        </div>
      </div>

      {state.status === "loading" && <p role="status" className="text-sm text-slate-300">Loading analytics…</p>}
      {state.status === "error" && <p role="alert" className="text-sm text-rose-300">Could not load analytics. Use Refresh to try again.</p>}
      {state.status === "ready" && (
        <>
          <div role="status" className="rounded-xl border border-white/10 bg-slate-950/50 p-4">
            <p className="text-sm text-slate-400">Total responses</p>
            <p className="text-3xl font-bold tabular-nums text-white">{numberFormat.format(data.totalResponses)}</p>
          </div>
          {data.totalResponses === 0 && <p className="text-sm text-slate-300">No responses submitted yet.</p>}
          <p className="text-xs text-slate-400">Choice percentages use all submissions as the denominator. Multiple checkbox selections may total more than 100%.</p>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {data.fields.map((field, index) => (
              <article key={index} className="min-w-0 rounded-xl border border-white/10 bg-slate-950/40 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <h4 className="font-semibold text-sm text-slate-100 break-words">{field.label}</h4>
                  <span className="text-xs text-slate-400 capitalize">{field.type}</span>
                </div>
                <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs tabular-nums">
                  <div><dt className="text-slate-400">Answered</dt><dd className="font-bold">{numberFormat.format(field.answeredCount)}</dd></div>
                  <div><dt className="text-slate-400">Unanswered</dt><dd className="font-bold">{numberFormat.format(field.unansweredCount)}</dd></div>
                  {field.unmappedCount > 0 && <div><dt className="text-slate-400">Unmapped</dt><dd className="font-bold">{numberFormat.format(field.unmappedCount)}</dd></div>}
                </dl>
                {field.options ? (
                  <ul className="space-y-3">
                    {field.options.map(({ option, count }) => {
                      const percentage = optionPercentage(count, data.totalResponses);
                      return (
                        <li key={option} className="space-y-1">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="text-slate-200 break-all">{option}</span>
                            <span className="text-slate-300 whitespace-nowrap tabular-nums">{numberFormat.format(count)} ({percentage}%)</span>
                          </div>
                          <div aria-hidden="true" className="h-2 bg-white/10 rounded-full overflow-hidden">
                            <div className="h-full bg-violet-400 rounded-full" style={{ width: `${percentage}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-400">Individual answers are not included in analytics.</p>
                )}
              </article>
            ))}
          </div>
          {data.fields.some((field) => field.unmappedCount > 0) && (
            <p className="text-xs text-slate-400">Unmapped answers contain no usable value for the current question. Removed or unknown choices are not displayed.</p>
          )}
        </>
      )}
    </section>
  );
}
