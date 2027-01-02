import React from "react";
import { Pin, PinOff } from "lucide-react";

export function MessagePinButton({ isPinned, disabled, onClick }) {
  return (
    <button
      type="button"
      aria-pressed={Boolean(isPinned)}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-300 hover:text-white hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
    >
      {isPinned ? <PinOff aria-hidden="true" className="h-3 w-3" /> : <Pin aria-hidden="true" className="h-3 w-3" />}
      {isPinned ? "Unpin message" : "Pin message"}
    </button>
  );
}

export default function PinnedMessages({ messages, canManagePins, loading, error, pending, onRetry, onUnpin }) {
  return (
    <details className="shrink-0 border-b border-white/10 bg-slate-950/60 text-slate-200">
      <summary className="cursor-pointer px-5 py-2 text-xs font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        <Pin aria-hidden="true" className="inline h-3.5 w-3.5 mr-1 text-amber-400" />
        Pinned messages ({messages.length})
      </summary>
      <div className="max-h-48 overflow-y-auto px-5 pb-3 space-y-2">
        {error && (
          <div role="alert" className="text-xs text-amber-300">
            {error} <button type="button" onClick={onRetry} className="underline">Retry</button>
          </div>
        )}
        {loading && <p role="status" className="text-xs text-slate-400">Loading pinned messages…</p>}
        {!loading && !error && messages.length === 0 && <p className="text-xs text-slate-400">No pinned messages in this channel.</p>}
        {messages.map(message => (
          <article key={message._id} className="rounded-xl border border-amber-400/20 bg-slate-900 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300">{message.sender?.name || "Participant"}</span>
              {canManagePins && <MessagePinButton isPinned disabled={loading || pending.includes(String(message._id))} onClick={() => onUnpin(message._id)} />}
            </div>
            <p className="text-xs text-slate-200 whitespace-pre-wrap break-words">{message.content}</p>
          </article>
        ))}
      </div>
    </details>
  );
}
