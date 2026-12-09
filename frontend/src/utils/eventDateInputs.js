const eventDateFields = [
  "eventStart", "eventEnd", "registrationStart", "registrationEnd", "submissionDeadline",
];

function formatLocalDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatEventDateInputs(event) {
  return Object.fromEntries(eventDateFields.map((field) => [field, formatLocalDateTime(event[field])]));
}

export function resolveEventDateInputs(inputs, savedEvent) {
  return Object.fromEntries(eventDateFields.map((field) => {
    const input = inputs[field];
    if (!input) return [field, null];

    const saved = savedEvent[field];
    // The input displays only minutes and cannot distinguish repeated local times at DST transitions.
    const instant = input === formatLocalDateTime(saved) ? saved : input;
    return [field, new Date(instant)];
  }));
}
