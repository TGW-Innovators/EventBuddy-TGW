const roundDateFields = ["startDate", "endDate", "submissionDeadline"];

function pad(number) {
  return String(number).padStart(2, "0");
}

/**
 * Format a stored round instant into the browser's local datetime-local value.
 * The stored instant is converted to the browser timezone; it is never sliced
 * from its UTC ISO string.
 */
function formatLocalDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatRoundDateInputs(round = {}) {
  return Object.fromEntries(
    roundDateFields.map((field) => [field, formatLocalDateTime(round[field])])
  );
}

/**
 * Resolve datetime-local inputs into instants for the API.
 * An unchanged input keeps the exact saved instant (important at DST
 * transitions). A changed input is interpreted in the browser's local
 * timezone and converted to an explicit UTC ISO timestamp by the caller's
 * Date serialization.
 */
export function resolveRoundDateInputs(inputs, savedRound = {}) {
  return Object.fromEntries(
    roundDateFields.map((field) => {
      const rawInput = inputs?.[field];
      if (!rawInput) return [field, null];

      const input = typeof rawInput === "string" ? rawInput.trim() : rawInput;
      if (!input) return [field, null];

      const saved = savedRound?.[field];
      // The datetime-local input shows only minutes, so it cannot distinguish
      // the two instants of a repeated local hour during a DST fall-back.
      const instant = saved && input === formatLocalDateTime(saved) ? saved : input;
      return [field, new Date(instant)];
    })
  );
}
