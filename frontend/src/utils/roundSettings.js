const NEUTRAL_BADGE = "text-slate-300 border-white/10 bg-white/5";
const WARNING_BADGE = "text-amber-400 border-amber-500/20 bg-amber-500/5";

/**
 * Organizer-managed round settings. The form controls and card badges both
 * render from this list.
 */
export const ROUND_SETTINGS = [
  {
    name: "isPublic",
    defaultValue: true,
    label: "Visible to participants",
    help: "When off, participants cannot see this round, its live timer, or select it when submitting. Organizers, admins and assigned judges still can.",
    badges: {
      on: { text: "Public", className: NEUTRAL_BADGE },
      off: { text: "Private", className: WARNING_BADGE },
    },
  },
  {
    name: "schedulePaused",
    defaultValue: false,
    label: "Pause automatic schedule",
    help: "Holds the current status instead of changing it at the start and end dates. Does not pause the live timer or the submission deadline.",
    badges: {
      on: { text: "Schedule: paused", className: WARNING_BADGE },
      off: { text: "Schedule: automatic", className: NEUTRAL_BADGE },
    },
  },
];

/** Read the settings from a round, using the defaults for missing values. */
export function normalizeRoundSettings(round) {
  return Object.fromEntries(
    ROUND_SETTINGS.map(({ name, defaultValue }) => [
      name,
      round?.[name] ?? defaultValue,
    ])
  );
}
