import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, CheckCheck, Inbox } from "lucide-react";
import api from "../services/api";
import { getSocket } from "../services/socket";
import Navbar from "../components/layout/Navbar";
import { subscribeNotificationRefetch } from "../utils/notificationSync";

function mergeNotifications(current, incoming) {
  const map = new Map(current.map((item) => [item._id, item]));
  for (const item of incoming) map.set(item._id, item);
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
  );
}

const Notifications = () => {
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (requestedPage = 1, append = false) => {
    setLoading(true);
    try {
      const response = await api.get("/notifications", {
        params: { page: requestedPage, limit: 20 },
      });
      const incoming = response.data?.notifications || [];
      setNotifications((current) =>
        append ? mergeNotifications(current, incoming) : mergeNotifications([], incoming)
      );
      setUnreadCount(response.data?.unreadCount || 0);
      setHasMore(Boolean(response.data?.hasMore));
      setPage(requestedPage);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const socket = getSocket();
    return subscribeNotificationRefetch(socket, () => load());
  }, [load]);

  const markRead = async (ids = []) => {
    await api.post("/notifications/mark-read", ids.length ? { ids } : { all: true });
    await load();
  };

  const resourceLink = (resource) => {
    if (resource?.kind === "event") return `/events/${resource.id}`;
    if (resource?.kind === "round") {
      return resource.eventId ? `/events/${resource.eventId}` : "/participant";
    }
    if (resource?.kind === "submission") return "/participant";
    if (resource?.kind === "registration") return "/participant";
    return "/";
  };

  return (
    <div className="min-h-screen bg-dashboard text-slate-100">
      <Navbar />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 pt-24 pb-16">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold flex items-center gap-3">
              <Bell className="h-7 w-7 text-primary" /> Notifications
            </h1>
            <p className="text-sm text-slate-400 mt-2">
              {unreadCount} unread notification{unreadCount === 1 ? "" : "s"}
            </p>
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => markRead()}
              className="inline-flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2 text-xs font-bold text-primary"
            >
              <CheckCheck className="h-4 w-4" /> Mark all read
            </button>
          )}
        </div>

        {loading && notifications.length === 0 ? (
          <p role="status" className="text-slate-400">Loading notifications...</p>
        ) : notifications.length === 0 ? (
          <div className="glass-card p-8 text-center text-slate-400">
            <Inbox className="h-8 w-8 mx-auto mb-3" />
            No notifications yet.
          </div>
        ) : (
          <div className="space-y-3">
            {notifications.map((notification) => (
              <article
                key={notification._id}
                className={`rounded-2xl border p-4 ${
                  notification.readAt
                    ? "border-white/5 bg-slate-900/30"
                    : "border-primary/30 bg-primary/10"
                }`}
              >
                <Link
                  to={resourceLink(notification.resource)}
                  onClick={() => !notification.readAt && markRead([notification._id])}
                  className="block"
                >
                  <p className="text-sm font-semibold text-slate-100">{notification.text}</p>
                  <p className="text-xs text-slate-500 mt-2">
                    {new Date(notification.createdAt).toLocaleString()}
                  </p>
                </Link>
              </article>
            ))}
            {hasMore && (
              <button
                type="button"
                onClick={() => load(page + 1, true)}
                disabled={loading}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-xs font-bold text-slate-300"
              >
                Load more
              </button>
            )}
          </div>
        )}
      </main>
    </div>
  );
};

export default Notifications;
