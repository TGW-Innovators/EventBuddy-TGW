export function getPollAvailability(poll, now = new Date()) {
  const isExpired = Boolean(
    poll?.isExpired || (poll?.expiresAt && now >= new Date(poll.expiresAt))
  );
  const isClosed = Boolean(poll?.isClosed || isExpired);
  return {
    isExpired,
    isClosed,
    canVote: !isClosed,
  };
}
