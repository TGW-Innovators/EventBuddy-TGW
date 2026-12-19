export function acceptSnapshot(previous, next, eventId, roundId) {
  if (next?.eventId !== eventId || next?.roundId !== roundId) return previous;
  if (previous?.eventId === eventId && previous.roundId === roundId &&
      previous.revision > next.revision) return previous;
  return next;
}

export function remainingSeconds(timer, now) {
  const deadline = Date.parse(timer.deadline);
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, Math.floor((deadline + timer.offsetMs - (timer.pausedAt ?? now)) / 1000));
}

// A reconnect loses room membership. Request a snapshot on connect and
// again on timer_refresh once the server confirms the event room join.
export function subscribeTimer(socket, eventId, roundId, setSnapshot) {
  const subscribe = () => socket.emit("timer_subscribe", { eventId, roundId });
  const refresh = data => {
    if (data?.eventId === eventId) subscribe();
  };
  const sync = data => setSnapshot(prev => acceptSnapshot(prev, data, eventId, roundId));
  const disconnect = () => setSnapshot(null);
  socket.on("timer_sync", sync);
  socket.on("timer_refresh", refresh);
  socket.on("disconnect", disconnect);
  socket.on("connect", subscribe);
  if (socket.connected) subscribe();
  return () => {
    socket.off("connect", subscribe);
    socket.off("timer_sync", sync);
    socket.off("timer_refresh", refresh);
    socket.off("disconnect", disconnect);
  };
}
