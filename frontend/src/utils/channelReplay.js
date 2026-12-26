// Redis stream IDs must be compared numerically, not lexicographically.
export function compareCursor(a, b) {
  const [am, as] = a.split("-").map(BigInt);
  const [bm, bs] = b.split("-").map(BigInt);
  return am === bm ? (as === bs ? 0 : as < bs ? -1 : 1) : am < bm ? -1 : 1;
}

export function createChannelReplay({ socket, channel, storage, key, apply, refresh, onError }) {
  let cursor = "0-0";
  try {
    const saved = storage.getItem(key);
    if (/^\d{1,20}-\d{1,20}$/.test(saved || "")) cursor = saved;
  } catch { /* Storage may be disabled. */ }
  let generation = 0;
  let syncing = true;
  let stopped = false;
  let pending = [];
  const room = `channel_${channel.communityId}_${channel.channelId}`;
  const acknowledge = (event) => {
    if (compareCursor(event.cursor, cursor) <= 0) return;
    apply(event);
    cursor = event.cursor;
    try { storage.setItem(key, cursor); } catch { /* Keep in-memory cursor. */ }
  };
  const request = (name, data) => new Promise((resolve, reject) => {
    socket.timeout(10000).emit(name, data, (err, response) => {
      if (err) reject(err);
      else if (!response?.success) reject(new Error(response?.code || response?.error || name));
      else resolve(response);
    });
  });
  const disconnect = () => { generation++; syncing = true; pending = []; };
  const live = (event) => {
    if (stopped || event.room !== room) return;
    if (syncing) pending.push(event);
    else acknowledge(event);
  };
  const connect = async () => {
    const run = ++generation;
    syncing = true;
    const active = () => !stopped && generation === run;
    try {
      await request("join_channel", channel);
      if (!active()) return;
      // Load durable state before applying replay; also restores state after reload.
      await refresh();
      if (!active()) return;
      let reset = false;
      for (;;) {
        const page = await request("channel_replay", { ...channel, cursor });
        if (!active()) return;
        if (page.resetRequired) {
          if (reset) throw new Error("Repeated replay reset");
          reset = true;
          await refresh();
          if (!active()) return;
          cursor = "0-0";
          try { storage.removeItem(key); } catch { /* Storage unavailable. */ }
          continue;
        }
        const previous = cursor;
        for (const event of page.events) acknowledge(event);
        if (!page.hasMore) break;
        if (cursor === previous) throw new Error("Replay cursor did not advance");
      }
      pending.sort((a, b) => compareCursor(a.cursor, b.cursor)).forEach(acknowledge);
      pending = [];
      syncing = false;
    } catch (error) {
      if (active()) { syncing = false; pending = []; onError(error); }
    }
  };
  socket.on("connect", connect);
  socket.on("disconnect", disconnect);
  socket.on("channel_replay_event", live);
  if (socket.connected) void connect();
  return () => {
    stopped = true;
    disconnect();
    socket.off("connect", connect);
    socket.off("disconnect", disconnect);
    socket.off("channel_replay_event", live);
  };
}
