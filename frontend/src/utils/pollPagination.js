export const DEFAULT_POLL_PAGE_SIZE = 20;

function pollKey(poll) {
  return poll && poll._id != null ? String(poll._id) : null;
}

/**
 * Merges an initial newest-first poll page with any live polls that arrived
 * while the request was in flight, deduplicating by _id.
 */
export function mergeInitialPolls(inFlightPolls = [], fetchedPolls = []) {
  const result = [];
  const seen = new Set();

  for (const poll of [...(inFlightPolls || []), ...(fetchedPolls || [])]) {
    const key = pollKey(poll);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    result.push(poll);
  }

  return result;
}

/**
 * Prepends a live Socket.IO poll in newest-first order without duplicating by _id.
 */
export function prependLivePoll(existingPolls = [], incomingPoll) {
  if (!incomingPoll) return existingPolls;
  const key = pollKey(incomingPoll);
  if (key && existingPolls.some((poll) => pollKey(poll) === key)) {
    return existingPolls.map((poll) => (pollKey(poll) === key ? incomingPoll : poll));
  }
  return [incomingPoll, ...existingPolls];
}

/**
 * Appends an older newest-first page of polls while skipping duplicates by _id.
 */
export function appendOlderPolls(existingPolls = [], olderPolls = []) {
  const result = [];
  const seen = new Set();

  for (const poll of existingPolls || []) {
    const key = pollKey(poll);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    result.push(poll);
  }

  for (const poll of olderPolls || []) {
    const key = pollKey(poll);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    result.push(poll);
  }

  return result;
}
