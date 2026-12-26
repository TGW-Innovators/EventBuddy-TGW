// Selects the round that the live timer may count down (issue #197).
//
// Only a round whose `status` is "active" is a countdown candidate. There is
// deliberately no fallback to the first round: when every round is upcoming,
// completed or cancelled, the timer must show an explicit no-active-round
// state instead of presenting a non-active round as the active one.

/**
 * Returns the first round with `status === "active"`, or null when no round is
 * active. If more than one round is active (a data inconsistency), the first
 * one in the list order returned by the API is used.
 */
export const selectActiveRound = (rounds) => {
  if (!Array.isArray(rounds)) return null;
  return rounds.find((round) => round?.status === "active") ?? null;
};

/**
 * Describes why there is no active round, so the timer can show a clear
 * upcoming/completed state instead of a misleading countdown.
 *
 * Returns one of: "active" (a round is active), "upcoming" (no active round,
 * but at least one round has not started), "completed" (all remaining rounds
 * are completed or cancelled), or "none" (the event has no rounds).
 */
export const getNoActiveRoundState = (rounds) => {
  const list = Array.isArray(rounds) ? rounds.filter(Boolean) : [];
  if (list.some((round) => round.status === "active")) return "active";
  if (list.length === 0) return "none";
  if (list.some((round) => round.status === "upcoming")) return "upcoming";
  return "completed";
};

export const NO_ACTIVE_ROUND_MESSAGES = Object.freeze({
  none: "No active round",
  upcoming: "No active round yet · next round upcoming",
  completed: "No active round · all rounds finished",
});

/**
 * Message for the no-active-round state. `state` is the value returned by
 * getNoActiveRoundState; unknown values fall back to the generic message.
 */
export const getNoActiveRoundMessage = (state) =>
  Object.hasOwn(NO_ACTIVE_ROUND_MESSAGES, state ?? "")
    ? NO_ACTIVE_ROUND_MESSAGES[state]
    : NO_ACTIVE_ROUND_MESSAGES.none;
