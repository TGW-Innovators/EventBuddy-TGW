// Socket pin events are invalidations, not snapshots: fetching the current
// server list makes duplicate and out-of-order events harmless.
export function isChannelPinChange(change, communityId, channelId) {
  return Boolean(change && communityId && channelId &&
    String(change.communityId) === String(communityId) &&
    change.channelId === channelId);
}

export function createPinRefreshTracker() {
  let latest = 0;
  let active = true;
  return {
    begin: () => ++latest,
    accepts: (requestId) => active && requestId === latest,
    cancel: () => { active = false; },
  };
}
