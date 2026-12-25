import React, { useId } from "react";
import { ROUND_SETTINGS, normalizeRoundSettings } from "../../utils/roundSettings.js";

export const RoundSettingsFields = ({ values, onChange, disabled = false }) => {
  const baseId = useId();

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {ROUND_SETTINGS.map(({ name, label, help }) => {
        const inputId = `${baseId}-${name}`;
        const helpId = `${inputId}-help`;
        return (
          <div key={name} className="flex items-start gap-2.5 rounded-xl bg-slate-900 border border-white/10 px-4 py-3">
            <input
              id={inputId}
              name={name}
              type="checkbox"
              checked={values[name]}
              onChange={onChange}
              disabled={disabled}
              aria-describedby={helpId}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
            <div className="space-y-1">
              <label htmlFor={inputId} className="block text-xs font-bold text-white cursor-pointer">{label}</label>
              <p id={helpId} className="text-xs text-slate-400 leading-relaxed">{help}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const RoundSettingsBadges = ({ round }) => {
  const values = normalizeRoundSettings(round);

  return (
    <div className="flex flex-wrap gap-2 mb-3">
      {ROUND_SETTINGS.map(({ name, badges }) => {
        const badge = values[name] ? badges.on : badges.off;
        return (
          <span key={name} className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${badge.className}`}>
            {badge.text}
          </span>
        );
      })}
    </div>
  );
};
