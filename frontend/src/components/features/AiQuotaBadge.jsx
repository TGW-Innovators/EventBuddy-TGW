import React, { useEffect, useState } from "react";
import { AlertTriangle, Clock, Gauge } from "lucide-react";
import {
  formatRetryWait,
  formatTokenCount,
  getSecondsUntilReset,
} from "../../utils/aiUsage";

const AiQuotaBadge = ({ aiUsage, className = "" }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!aiUsage?.resetAt) return undefined;
    setNowMs(Date.now());
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 30000);
    return () => clearInterval(interval);
  }, [aiUsage?.resetAt]);

  if (!aiUsage) return null;

  if (aiUsage.bypassed) {
    return (
      <div
        className={`flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[11px] text-emerald-300 ${className}`}
      >
        <Gauge className="h-3.5 w-3.5 shrink-0" />
        <span>AI usage quota bypass active</span>
      </div>
    );
  }

  const reqLimit = aiUsage.limits?.requests;
  const tokLimit = aiUsage.limits?.tokens;
  const secondsLeft = getSecondsUntilReset(aiUsage, nowMs);
  const resetText = secondsLeft === null
    ? null
    : secondsLeft === 0
      ? "Resets now"
      : `Resets in ${formatRetryWait(secondsLeft)}`;
  const isExceeded = Boolean(aiUsage.exceeded)
    || (reqLimit && reqLimit.remaining === 0)
    || (tokLimit && tokLimit.remaining === 0);
  const isLow = !isExceeded && (
    (reqLimit && reqLimit.limit > 0 && reqLimit.remaining / reqLimit.limit <= 0.25)
    || (tokLimit && tokLimit.limit > 0 && tokLimit.remaining / tokLimit.limit <= 0.25)
  );

  const toneClasses = isExceeded
    ? "border-red-500/30 bg-red-500/10 text-red-200"
    : isLow
      ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
      : "border-white/10 bg-white/[0.03] text-slate-300";

  const Icon = isExceeded ? AlertTriangle : Gauge;

  return (
    <div
      role={isExceeded ? "alert" : "status"}
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-xl border px-3 py-2 text-[11px] ${toneClasses} ${className}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <Icon className="h-3.5 w-3.5 shrink-0" />
          <span>
            {isExceeded ? "AI Quota Reached" : "AI Quota"}
            {aiUsage.bindingScope ? ` (${aiUsage.bindingScope})` : ""}
          </span>
        </span>

        {reqLimit && (
          <span className="font-mono text-[10.5px] opacity-90">
            {reqLimit.remaining}/{reqLimit.limit} calls left
          </span>
        )}

        {tokLimit && (
          <span className="font-mono text-[10.5px] opacity-90">
            {formatTokenCount(tokLimit.remaining)}/{formatTokenCount(tokLimit.limit)} tokens left
          </span>
        )}
      </div>

      {resetText && (
        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] opacity-85">
          <Clock className="h-3 w-3 shrink-0" />
          <span>{resetText}</span>
        </span>
      )}
    </div>
  );
};

export default AiQuotaBadge;
