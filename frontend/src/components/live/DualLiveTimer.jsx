import React, { useState, useEffect, useRef } from "react";
import { Clock, Play, Pause, Plus, RotateCcw, AlertTriangle, Sparkles, Volume2, VolumeX } from "lucide-react";
import { toast } from "react-hot-toast";
import { EMPTY_ROUND_REMAINING, getRoundDeadlineMs, getRoundRemaining, collectRoundWarnings } from "../../utils/roundCountdown";

// Synthesize pleasant ambient chime without external audio files
const playChime = (frequency = 880, duration = 0.5) => {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(frequency, ctx.currentTime);
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch (err) {
    // AudioContext blocked or not supported
  }
};

const DualLiveTimer = ({ event, activeRound, isOrganizer, socket }) => {
  const [eventRemaining, setEventRemaining] = useState({ days: 0, hours: 0, minutes: 0, seconds: 0, isEnded: false });
  const activeRoundId = activeRound?._id;
  const roundDeadlineMs = getRoundDeadlineMs(activeRound);
  // Start from the real time left so the first render does not flash 00:00:00
  // for a second before the interval below ticks.
  const [roundRemaining, setRoundRemaining] = useState(() =>
    roundDeadlineMs === null ? EMPTY_ROUND_REMAINING : getRoundRemaining(roundDeadlineMs, Date.now())
  );
  const [isPaused, setIsPaused] = useState(false);
  const [roundOverrideSeconds, setRoundOverrideSeconds] = useState(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const alertedMarksByRound = useRef(new Map());
  const previousTick = useRef(null);

  // Socket.io sync listener
  useEffect(() => {
    if (!socket) return;
    const handleTimerSync = (data) => {
      if (data.action === "pause") setIsPaused(true);
      if (data.action === "resume") setIsPaused(false);
      if (data.action === "extend") {
        setRoundOverrideSeconds((prev) => (prev !== null ? prev : 0) + (data.extraMinutes || 15) * 60);
        toast.success(`Organizer extended the round by ${data.extraMinutes} minutes!`);
      }
      if (data.action === "reset") {
        setRoundOverrideSeconds(null);
        setIsPaused(false);
      }
    };

    socket.on("timer_sync", handleTimerSync);
    return () => {
      socket.off("timer_sync", handleTimerSync);
    };
  }, [socket]);

  // Event Level Countdown
  useEffect(() => {
    if (!event?.eventEnd) return;

    const interval = setInterval(() => {
      const now = new Date().getTime();
      const end = new Date(event.eventEnd).getTime();
      const diff = end - now;

      if (diff <= 0) {
        setEventRemaining({ days: 0, hours: 0, minutes: 0, seconds: 0, isEnded: true });
        clearInterval(interval);
      } else {
        const days = Math.floor(diff / (1000 * 60 * 60 * 24));
        const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        const seconds = Math.floor((diff % (1000 * 60)) / 1000);
        setEventRemaining({ days, hours, minutes, seconds, isEnded: false });
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [event?.eventEnd]);

  // Round Level Countdown
  useEffect(() => {
    if (roundDeadlineMs === null) {
      previousTick.current = null;
      setRoundRemaining(EMPTY_ROUND_REMAINING);
      return;
    }

    const readRemaining = () => getRoundRemaining(roundDeadlineMs, Date.now(), roundOverrideSeconds || 0);
    const initial = readRemaining();
    const scheduleKey = JSON.stringify([activeRoundId, roundDeadlineMs, roundOverrideSeconds]);
    if (previousTick.current?.key !== scheduleKey) {
      previousTick.current = { key: scheduleKey, seconds: initial.totalSeconds };
    }

    const tick = () => {
      if (isPaused) return;
      const remaining = readRemaining();
      const previous = previousTick.current.seconds;
      previousTick.current.seconds = remaining.totalSeconds;
      setRoundRemaining(remaining);

      const warnings = collectRoundWarnings(
        alertedMarksByRound.current, activeRoundId, previous, remaining.totalSeconds
      );
      if (!soundEnabled) return;
      for (const threshold of warnings) {
        if (threshold === 900) {
          playChime(587, 0.4);
          toast("⚠️ 15 minutes remaining in current round!", { icon: "⏰" });
        } else if (threshold === 300) {
          playChime(659, 0.6);
          toast("⚠️ 5 minutes remaining! Finalize your deliverables.", { icon: "🚨" });
        } else if (threshold === 60) {
          playChime(880, 1.0);
          toast("🚨 1 MINUTE REMAINING!", { icon: "🔥" });
        }
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeRoundId, roundDeadlineMs, isPaused, roundOverrideSeconds, soundEnabled]);

  // Organizer controls
  const handleTogglePause = () => {
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    if (socket && event?._id) {
      socket.emit("timer_control", {
        eventId: event._id,
        action: nextPaused ? "pause" : "resume",
      });
    }
  };

  const handleExtend = (extraMinutes) => {
    setRoundOverrideSeconds((prev) => (prev !== null ? prev : 0) + extraMinutes * 60);
    toast.success(`Extended by ${extraMinutes} mins`);
    if (socket && event?._id) {
      socket.emit("timer_control", {
        eventId: event._id,
        action: "extend",
        extraMinutes,
      });
    }
  };

  const handleReset = () => {
    setRoundOverrideSeconds(null);
    setIsPaused(false);
    toast("Round timer reset to official schedule.");
    if (socket && event?._id) {
      socket.emit("timer_control", {
        eventId: event._id,
        action: "reset",
      });
    }
  };

  const pad = (n) => String(n).padStart(2, "0");

  return (
    <div className="glass-card border border-primary/30 p-6 rounded-3xl bg-gradient-to-br from-slate-900/95 via-slate-900/80 to-slate-950 shadow-2xl relative overflow-hidden space-y-6">
      
      {/* Header bar */}
      <div className="flex items-center justify-between border-b border-white/10 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-primary/20 text-primary flex items-center justify-center font-bold">
            <Clock className="h-5 w-5 animate-pulse" />
          </div>
          <div>
            <h3 className="text-sm font-black uppercase tracking-wider text-white flex items-center gap-2">
              <span>Dual Synchronized Live Timer</span>
              <span className="text-[10px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                LIVE
              </span>
            </h3>
            <p className="text-[11px] text-slate-400">Synchronized real-time round countdown across all participants</p>
          </div>
        </div>

        <button
          onClick={() => setSoundEnabled(!soundEnabled)}
          className={`p-2 rounded-xl border transition-all ${
            soundEnabled ? "bg-primary/20 text-primary border-primary/40" : "bg-slate-900 text-slate-500 border-white/10"
          }`}
          title={soundEnabled ? "Mute audio alerts" : "Enable audio alerts"}
        >
          {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
        </button>
      </div>

      {/* Dual Clocks Layout */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        
        {/* CLOCK 1: Event Overall Countdown */}
        <div className="bg-slate-950/60 border border-white/10 p-5 rounded-2xl flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400">
              Event Total Clock
            </span>
            <span className="text-[10px] font-mono text-slate-500">{event?.title || "Hackathon Cohort"}</span>
          </div>

          <div className="flex items-center justify-center gap-2 sm:gap-3 py-2">
            <div className="flex flex-col items-center">
              <div className="w-14 sm:w-16 h-16 sm:h-18 bg-slate-900 border border-white/10 rounded-2xl flex items-center justify-center text-2xl sm:text-3xl font-black text-white font-mono shadow-inner">
                {pad(eventRemaining.days)}
              </div>
              <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Days</span>
            </div>
            <span className="text-xl font-black text-primary pb-4">:</span>

            <div className="flex flex-col items-center">
              <div className="w-14 sm:w-16 h-16 sm:h-18 bg-slate-900 border border-white/10 rounded-2xl flex items-center justify-center text-2xl sm:text-3xl font-black text-white font-mono shadow-inner">
                {pad(eventRemaining.hours)}
              </div>
              <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Hours</span>
            </div>
            <span className="text-xl font-black text-primary pb-4">:</span>

            <div className="flex flex-col items-center">
              <div className="w-14 sm:w-16 h-16 sm:h-18 bg-slate-900 border border-white/10 rounded-2xl flex items-center justify-center text-2xl sm:text-3xl font-black text-white font-mono shadow-inner">
                {pad(eventRemaining.minutes)}
              </div>
              <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Mins</span>
            </div>
            <span className="text-xl font-black text-primary pb-4">:</span>

            <div className="flex flex-col items-center">
              <div className="w-14 sm:w-16 h-16 sm:h-18 bg-slate-900 border border-white/10 rounded-2xl flex items-center justify-center text-2xl sm:text-3xl font-black text-primary font-mono shadow-inner">
                {pad(eventRemaining.seconds)}
              </div>
              <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Secs</span>
            </div>
          </div>
        </div>

        {/* CLOCK 2: Active Round Countdown */}
        <div className={`bg-slate-950/60 border p-5 rounded-2xl flex flex-col justify-between space-y-3 ${
          roundRemaining.totalSeconds <= 300 && roundRemaining.totalSeconds > 0
            ? "border-red-500/50 shadow-lg shadow-red-500/10 animate-pulse"
            : "border-secondary/30"
        }`}>
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-secondary flex items-center gap-1.5">
              <Sparkles className="h-3 w-3" /> Active Round Countdown
            </span>
            <span className="text-[10px] font-bold text-white px-2 py-0.5 rounded bg-secondary/20">
              {activeRound?.name || activeRound?.title || "Round in Progress"}
            </span>
          </div>

          {roundDeadlineMs === null ? (
            <div className="flex flex-col items-center justify-center text-center py-6 space-y-1">
              <span className="text-sm font-bold text-slate-300">
                {activeRound ? "No submission deadline set" : "No active round"}
              </span>
              <span className="text-[11px] text-slate-500">
                {activeRound ? "The countdown starts once this round has a submission deadline." : "No round has been scheduled yet."}
              </span>
            </div>
          ) : (
          <div className="flex items-center justify-center gap-2 sm:gap-4 py-2">
            <div className="flex flex-col items-center">
              <div className="w-16 sm:w-20 h-16 sm:h-18 bg-slate-900 border border-secondary/30 rounded-2xl flex items-center justify-center text-2xl sm:text-3xl font-black text-white font-mono shadow-inner">
                {pad(roundRemaining.hours)}
              </div>
              <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Hours</span>
            </div>
            <span className="text-xl font-black text-secondary pb-4">:</span>

            <div className="flex flex-col items-center">
              <div className="w-16 sm:w-20 h-16 sm:h-18 bg-slate-900 border border-secondary/30 rounded-2xl flex items-center justify-center text-2xl sm:text-3xl font-black text-white font-mono shadow-inner">
                {pad(roundRemaining.minutes)}
              </div>
              <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Mins</span>
            </div>
            <span className="text-xl font-black text-secondary pb-4">:</span>

            <div className="flex flex-col items-center">
              <div className="w-16 sm:w-20 h-16 sm:h-18 bg-slate-900 border border-secondary/30 rounded-2xl flex items-center justify-center text-2xl sm:text-3xl font-black text-secondary font-mono shadow-inner">
                {pad(roundRemaining.seconds)}
              </div>
              <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Secs</span>
            </div>
          </div>
          )}
        </div>

      </div>

      {/* ORGANIZER LIVE TIMER CONTROLS */}
      {isOrganizer && (
        <div className="bg-slate-950/80 border border-white/10 p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-400 uppercase tracking-wider">
            <span>Organizer Controls:</span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={handleTogglePause}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                isPaused ? "bg-emerald-500 text-white" : "bg-amber-500/20 text-amber-400 border border-amber-500/30 hover:bg-amber-500/30"
              }`}
            >
              {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              <span>{isPaused ? "Resume Timer" : "Pause Timer"}</span>
            </button>

            <button
              onClick={() => handleExtend(15)}
              className="px-3 py-1.5 bg-primary/20 text-primary border border-primary/30 hover:bg-primary/30 rounded-xl text-xs font-bold flex items-center gap-1"
            >
              <Plus className="h-3.5 w-3.5" /> +15m
            </button>

            <button
              onClick={() => handleExtend(30)}
              className="px-3 py-1.5 bg-primary/20 text-primary border border-primary/30 hover:bg-primary/30 rounded-xl text-xs font-bold flex items-center gap-1"
            >
              <Plus className="h-3.5 w-3.5" /> +30m
            </button>

            <button
              onClick={handleReset}
              className="p-1.5 bg-slate-900 border border-white/10 hover:border-white/30 rounded-xl text-slate-400 hover:text-white"
              title="Reset timer override"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

    </div>
  );
};

export default DualLiveTimer;
