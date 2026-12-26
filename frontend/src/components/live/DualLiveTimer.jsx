import { subscribeTimer } from "../../utils/timerSnapshot";
import React, { useState, useEffect, useRef } from "react";
import { Clock, Play, Pause, Plus, RotateCcw, AlertTriangle, Sparkles, Volume2, VolumeX } from "lucide-react";
import { toast } from "react-hot-toast";
import { EMPTY_ROUND_REMAINING, getRoundDeadlineMs, getRoundRemaining, collectRoundWarnings, getRoundDisplayName } from "../../utils/roundCountdown";
import { getNoActiveRoundMessage } from "../../utils/activeRound";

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

const DualLiveTimer = ({ event, activeRound: timerRound, noActiveRoundState, isOrganizer, socket }) => {
  // Defensive guard (issue #197): a round that is not active is never shown as
  // the active round, even if a caller passes one.
  const activeRound = timerRound?.status === "active" ? timerRound : null;
  const [eventRemaining, setEventRemaining] = useState({ days: 0, hours: 0, minutes: 0, seconds: 0, isEnded: false });
  const [now, setNow] = useState(Date.now);
  const [snapshot, setSnapshot] = useState(null);
  const eventId = event?._id;
  const displayRoundId = activeRound?._id;
  const roundId = activeRound?.status === "active" ? activeRound._id : null;
  const timer = roundId && snapshot?.roundId === roundId && snapshot.eventId === eventId
    ? snapshot : null;
  const deadline = timer ? getRoundDeadlineMs({ submissionDeadline: timer.deadline }) : getRoundDeadlineMs(activeRound);
  const pausedAt = timer ? timer.pausedAt : activeRound?.timer?.pausedAt;
  const offsetMs = timer ? timer.offsetMs : activeRound?.timer?.offsetMs ?? 0;
  const isPaused = pausedAt != null;
  const roundRemaining = deadline === null ? EMPTY_ROUND_REMAINING
    : getRoundRemaining(deadline + offsetMs, pausedAt ?? now);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const alertedMarksByRound = useRef(new Map());
  const previousTick = useRef(null);

  useEffect(() => {
    setSnapshot(null);
    if (!socket || !eventId || !roundId) return;
    return subscribeTimer(socket, eventId, roundId, setSnapshot);
  }, [socket, eventId, roundId]);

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
    if (deadline === null) {
      previousTick.current = null;
      return;
    }

    const readRemaining = time => getRoundRemaining(deadline + offsetMs, time);
    const initial = readRemaining(pausedAt ?? Date.now());
    const scheduleKey = JSON.stringify([displayRoundId, deadline, offsetMs]);
    if (previousTick.current?.key !== scheduleKey) {
      previousTick.current = { key: scheduleKey, seconds: initial.totalSeconds };
    }

    const tick = () => {
      if (isPaused) return;
      const time = Date.now();
      const remaining = readRemaining(time);
      const previous = previousTick.current.seconds;
      previousTick.current.seconds = remaining.totalSeconds;
      setNow(time);

      const warnings = collectRoundWarnings(
        alertedMarksByRound.current, displayRoundId, previous, remaining.totalSeconds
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
  }, [displayRoundId, deadline, isPaused, pausedAt, offsetMs, soundEnabled]);

  const control = (action, extraMinutes) => {
    if (!socket?.connected || !timer) return;
    socket.emit("timer_control", { eventId, roundId, revision: timer.revision, action, extraMinutes });
  };
  const handleTogglePause = () => control(isPaused ? "resume" : "pause");
  const handleExtend = minutes => control("extend", minutes);
  const handleReset = () => control("reset");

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
              {getRoundDisplayName(activeRound)}{isPaused && " · Paused"}
            </span>
          </div>

          {deadline === null ? (
            <p className="text-center text-sm text-slate-400">
              {activeRound
                ? "No submission deadline set"
                : getNoActiveRoundMessage(timerRound ? "none" : noActiveRoundState)}
            </p>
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
      {isOrganizer && timer?.deadline && (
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
