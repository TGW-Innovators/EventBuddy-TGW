export function subscribeNotificationRefetch(socket, refetch) {
  const onCreated = () => refetch();
  const onConnect = () => refetch();
  socket.on("notification_created", onCreated);
  socket.on("connect", onConnect);
  return () => {
    socket.off("notification_created", onCreated);
    socket.off("connect", onConnect);
  };
}
