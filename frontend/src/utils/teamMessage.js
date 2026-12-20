// Acknowledgements confirm server acceptance, not recipient delivery.
export function sendTeamMessage(socket, payload, timeoutMs = 5000) {
  if (!socket?.connected) {
    return Promise.reject(new Error("Not connected. Reconnect and try again."));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      socket.off("disconnect", disconnected);
      if (error) reject(error);
      else resolve();
    };
    const disconnected = () => finish(new Error("Connection lost. Message acceptance is unknown; check before retrying."));
    socket.on("disconnect", disconnected);
    try {
      // Volatile avoids buffering a message across a connection loss.
      socket.volatile.timeout(timeoutMs).emit("announcement_push", payload, (error, response) => {
        if (error) finish(new Error("No server confirmation. Check the connection before retrying."));
        else if (response?.success !== true) finish(new Error(response?.message || "Message rejected by server."));
        else finish();
      });
    } catch {
      finish(new Error("Unable to send message. Reconnect and try again."));
    }
  });
}
