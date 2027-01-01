const CHOICE_TYPES = new Set(["dropdown", "radio", "checkbox"]);
const PRIVATE_TYPES = new Set(["text", "email", "textarea"]);

// Count only configured questions and choices. Never return participant-provided
// values, identifiers, timestamps or answer-derived labels.
async function summarizeFormResponses(fields, responses) {
  const summaries = fields
    .filter((field) => CHOICE_TYPES.has(field.type) || PRIVATE_TYPES.has(field.type))
    .map((field) => {
      const options = CHOICE_TYPES.has(field.type)
        ? [...new Set((field.options || []).filter((option) => typeof option === "string" && option.trim()))]
        : [];
      return {
        label: field.label,
        type: field.type,
        answeredCount: 0,
        unansweredCount: 0,
        unmappedCount: 0,
        counts: new Map(options.map((option) => [option, 0])),
      };
    });

  let totalResponses = 0;
  for await (const response of responses) {
    totalResponses += 1;
    const answers = response.answers;
    const hasAnswerMap = answers && typeof answers === "object" && !Array.isArray(answers);
    for (const summary of summaries) {
      const value = hasAnswerMap && Object.hasOwn(answers, summary.label)
        ? answers[summary.label]
        : undefined;
      if (value == null || (typeof value === "string" && !value.trim()) ||
          (summary.type === "checkbox" && Array.isArray(value) && value.length === 0)) {
        summary.unansweredCount += 1;
        continue;
      }

      if (PRIVATE_TYPES.has(summary.type)) {
        if (typeof value === "string") summary.answeredCount += 1;
        else summary.unmappedCount += 1;
        continue;
      }

      // Use a Set so legacy duplicate checkbox selections cannot inflate counts.
      // A selection removed from the current definition is never an output label.
      const selections = summary.type === "checkbox"
        ? (Array.isArray(value) ? new Set(value) : [])
        : [value];
      let matched = false;
      for (const selection of selections) {
        if (!summary.counts.has(selection)) continue;
        summary.counts.set(selection, summary.counts.get(selection) + 1);
        matched = true;
      }
      if (matched) summary.answeredCount += 1;
      else summary.unmappedCount += 1;
    }
  }

  return {
    totalResponses,
    fields: summaries.map(({ counts, ...summary }) => ({
      ...summary,
      ...(CHOICE_TYPES.has(summary.type) && {
        options: [...counts].map(([option, count]) => ({ option, count })),
      }),
    })),
  };
}

module.exports = { summarizeFormResponses };
