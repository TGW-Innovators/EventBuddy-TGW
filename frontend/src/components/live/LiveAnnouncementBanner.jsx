import React, { useState, useEffect } from "react";
import { Megaphone, X, Send, AlertTriangle, Info, Bell, Sparkles } from "lucide-react";
import api from "../../services/api";
import { toast } from "react-hot-toast";
import {
  ANNOUNCEMENT_LIVE_EVENT,
  ANNOUNCEMENT_UPDATED_EVENT,
  ANNOUNCEMENT_DELETED_EVENT,
  isPersistedAnnouncementForEvent,
} from "../../utils/announcementFeed";

const PRESET_TEMPLATES = [
  { label: "15m Left in Round", title: "15 Minutes Left in Round!", priority: "warning" },
  { label: "Submissions Open", title: "Submissions are now OPEN!", priority: "urgent" },
  { label: "Submissions Closed", title: "Submissions are now CLOSED!", priority: "urgent" },
  { label: "API Keys Refreshed", title: "Challenge API Keys have been refreshed in resources.", priority: "info" },
  { label: "Lunch/Break Announcement", title: "Lunch is being served at Venue / Virtual Cafeteria.", priority: "info" },
];

const playUrgentChime = () => {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1100, ctx.currentTime + 0.1);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch (err) {}
};

const LiveAnnouncementBanner = ({ eventId, isOrganizer, socket }) => {
  const [activeAnnouncement, setActiveAnnouncement] = useState(null);
  const [isDismissed, setIsDismissed] = useState(false);
  const [showComposer, setShowComposer] = useState(false);

  // Composer fields
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState("urgent");
  const [visibleTo, setVisibleTo] = useState("all");
  const [isPosting, setIsPosting] = useState(false);

  // Reset dismiss state whenever the active banner is cleared.
  useEffect(() => {
    if (!activeAnnouncement) {
      setIsDismissed(false);
    }
  }, [activeAnnouncement]);

  // Listen for live announcements, updates, and deletions emitted from Socket
  useEffect(() => {
    if (!socket) return;

    const handleLiveAnnouncement = (announcement) => {
      if (
        eventId &&
        announcement?.event != null &&
        !isPersistedAnnouncementForEvent(announcement, eventId)
      ) {
        return;
      }
      setActiveAnnouncement(announcement);
      setIsDismissed(false);
      if (announcement.priority === "urgent") {
        playUrgentChime();
      }
      toast.custom(
        (t) => (
          <div
            className={`${
              t.visible ? "animate-in fade-in zoom-in-95" : "animate-out fade-out zoom-out-95"
            } max-w-md w-full bg-slate-900 border border-primary/40 shadow-2xl rounded-2xl p-4 flex items-center gap-3 text-white pointer-events-auto`}
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/20 text-primary">
              <Megaphone className="h-5 w-5" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-primary">Live Announcement</p>
              <p className="text-xs font-bold truncate">{announcement.title}</p>
            </div>
          </div>
        ),
        { duration: 6000 }
      );
    };

    const handleAnnouncementUpdated = (announcement) => {
      if (!isPersistedAnnouncementForEvent(announcement, eventId)) return;
      setActiveAnnouncement((current) =>
        current && String(current._id) === String(announcement._id) ? announcement : current
      );
    };

    const handleAnnouncementDeleted = (payload) => {
      if (!isPersistedAnnouncementForEvent(payload, eventId)) return;
      setActiveAnnouncement((current) =>
        current && String(current._id) === String(payload._id) ? null : current
      );
    };

    socket.on(ANNOUNCEMENT_LIVE_EVENT, handleLiveAnnouncement);
    socket.on(ANNOUNCEMENT_UPDATED_EVENT, handleAnnouncementUpdated);
    socket.on(ANNOUNCEMENT_DELETED_EVENT, handleAnnouncementDeleted);
    return () => {
      socket.off(ANNOUNCEMENT_LIVE_EVENT, handleLiveAnnouncement);
      socket.off(ANNOUNCEMENT_UPDATED_EVENT, handleAnnouncementUpdated);
      socket.off(ANNOUNCEMENT_DELETED_EVENT, handleAnnouncementDeleted);
    };
  }, [socket, eventId]);

  const handleApplyTemplate = (tpl) => {
    setTitle(tpl.title);
    setPriority(tpl.priority);
  };

  const handlePostPush = async (e) => {
    e.preventDefault();
    if (!title.trim()) {
      toast.error("Please enter an announcement title.");
      return;
    }

    setIsPosting(true);
    try {
      const res = await api.post("/announcements/live-push", {
        eventId,
        title,
        body: body || title,
        priority,
        visibleTo,
      });

      if (res.data?.success) {
        toast.success("Live announcement broadcasted!");
        setTitle("");
        setBody("");
        setVisibleTo("all");
        setShowComposer(false);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to broadcast announcement.");
    } finally {
      setIsPosting(false);
    }
  };

  const getBannerColor = (p) => {
    switch (p) {
      case "urgent":
        return "bg-gradient-to-r from-red-600/90 via-rose-600/90 to-red-600/90 border-red-500/50 text-white";
      case "warning":
        return "bg-gradient-to-r from-amber-600/90 via-orange-600/90 to-amber-600/90 border-amber-500/50 text-white";
      default:
        return "bg-gradient-to-r from-cyan-600/90 via-blue-600/90 to-cyan-600/90 border-cyan-500/50 text-white";
    }
  };

  return (
    <div className="space-y-3">
      {/* Floating Active Announcement Banner */}
      {activeAnnouncement && !isDismissed && (
        <div
          className={`w-full p-3 sm:p-4 rounded-2xl border shadow-xl flex items-center justify-between gap-3 animate-in slide-in-from-top duration-300 ${getBannerColor(
            activeAnnouncement.priority
          )}`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-8 w-8 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
              <Megaphone className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <span className="text-[9px] font-black uppercase tracking-widest bg-white/20 px-2 py-0.5 rounded-full mr-2">
                {activeAnnouncement.priority || "Live"}
              </span>
              <strong className="text-xs sm:text-sm font-bold truncate inline-block align-middle">
                {activeAnnouncement.title}
              </strong>
              {activeAnnouncement.body && activeAnnouncement.body !== activeAnnouncement.title && (
                <p className="text-xs opacity-90 truncate mt-0.5">{activeAnnouncement.body}</p>
              )}
            </div>
          </div>

          <button
            onClick={() => setIsDismissed(true)}
            className="p-1 hover:bg-white/20 rounded-lg transition-colors shrink-0"
            title="Dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Organizer Quick Broadcast Trigger & Drawer */}
      {isOrganizer && (
        <div className="glass-card border border-primary/30 p-4 rounded-2xl space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-primary" />
              <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                Real-Time Push Broadcast Widget
              </h4>
            </div>
            <button
              onClick={() => setShowComposer(!showComposer)}
              className="text-xs font-bold text-primary hover:text-primary/80 transition-colors"
            >
              {showComposer ? "Close Composer" : "+ New Live Push"}
            </button>
          </div>

          {showComposer && (
            <form onSubmit={handlePostPush} className="space-y-3 pt-2 border-t border-white/10">
              {/* Presets */}
              <div className="space-y-1">
                <span className="text-[10px] font-bold uppercase text-slate-400">Quick Preset Templates:</span>
                <div className="flex flex-wrap gap-1.5">
                  {PRESET_TEMPLATES.map((tpl, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleApplyTemplate(tpl)}
                      className="px-2.5 py-1 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-[10px] font-semibold text-slate-300 hover:text-white transition-all"
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Title input */}
              <div>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. 15 Minutes Left in Round 1!"
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              {/* Priority & Audience selection */}
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Priority:</span>
                  {["info", "warning", "urgent"].map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPriority(p)}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase transition-all ${
                        priority === p
                          ? p === "urgent"
                            ? "bg-red-500 text-white"
                            : p === "warning"
                            ? "bg-amber-500 text-slate-950"
                            : "bg-cyan-500 text-slate-950"
                          : "bg-slate-900 text-slate-500 border border-white/5"
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Audience:</span>
                  <select
                    value={visibleTo}
                    onChange={(e) => setVisibleTo(e.target.value)}
                    className="bg-slate-950 border border-white/10 rounded-lg px-2.5 py-1 text-slate-300 text-[10px] font-bold uppercase focus:outline-none focus:ring-1 focus:ring-primary"
                  >
                    <option value="all">Everyone (Public Banner)</option>
                    <option value="registered">Registered Attendees Only</option>
                    <option value="shortlisted">Shortlisted Finalists Only</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={isPosting}
                  className="btn-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5 shadow-md shadow-primary/20 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{isPosting ? "Broadcasting..." : "Broadcast to All Participants"}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
};

export default LiveAnnouncementBanner;
