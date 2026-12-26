import React from "react";
export default function SubmissionLoadMore({ page, totalPages, totalCount, count, loading, onLoadMore, label = "submissions" }) {
  return <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs text-slate-400">
    <span role="status">Loaded {count} of {totalCount} {label} (page {totalPages ? page : 0} of {totalPages})</span>
    {page < totalPages && <button type="button" disabled={loading} onClick={onLoadMore}
      className="rounded-xl border border-white/20 px-4 py-2 text-white disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary">
      {loading ? "Loading…" : `Load more ${label}`}
    </button>}
  </div>;
}
