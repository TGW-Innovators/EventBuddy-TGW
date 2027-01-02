// Keep replay event routing in one place so the component and regression tests
// exercise the same event-to-state integration path.
export function applyCommunityReplayEvent({
  event,
  payload,
  channelId,
  onMessage,
  onReaction,
  onPollCreated,
  onPollVoted,
}) {
  if (!payload || typeof payload !== "object") return;
  switch (event) {
    case "chat_message":
      if (payload.channel === channelId) onMessage(payload);
      break;
    case "message_reaction":
      onReaction(payload);
      break;
    case "poll_created":
      if (payload.channel === channelId) onPollCreated(payload);
      break;
    case "poll_voted":
      onPollVoted(payload);
      break;
    default:
      break;
  }
}
