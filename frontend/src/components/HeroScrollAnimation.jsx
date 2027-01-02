import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import {
  Sparkles,
  ArrowRight,
  Compass,
  Users,
  Target,
  Zap,
  Radio,
} from "lucide-react";

/**
 * Animated counter for hero platform stats.
 */
const HeroCounter = ({ end, suffix = "", prefix = "", decimals = 0, color = "text-white" }) => {
  const [count, setCount] = useState(0);
  const ref = useRef(null);
  const started = useRef(false);

  useEffect(() => {
    const safeEnd = Number.isFinite(Number(end)) ? Number(end) : 0;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced) {
      setCount(safeEnd);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !started.current) {
          started.current = true;
          const duration = 1400;
          const steps = 45;
          const increment = safeEnd / steps;
          let current = 0;
          const timer = setInterval(() => {
            current += increment;
            if (current >= safeEnd) {
              setCount(safeEnd);
              clearInterval(timer);
            } else {
              setCount(decimals > 0 ? Number(current.toFixed(decimals)) : Math.floor(current));
            }
          }, duration / steps);
        }
      },
      { threshold: 0.2 }
    );

    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [end, decimals]);

  return (
    <span ref={ref} className={`text-3xl sm:text-4xl font-heading font-black tracking-tight ${color}`}>
      {prefix}
      {decimals > 0 ? count.toFixed(decimals) : count.toLocaleString()}
      {suffix}
    </span>
  );
};

const HeroScrollAnimation = ({
  isAuthenticated = false,
  user = null,
  liveStats = null,
  onExploreClick,
}) => {
  const dashboardPath = isAuthenticated
    ? user?.role === "organizer" || user?.role === "admin"
      ? "/organizer"
      : "/participant"
    : "/register?role=organizer";

  return (
    <section className="relative w-full bg-[#08080E] overflow-hidden pt-28 pb-16 sm:pt-32 sm:pb-20">
      {/* Subtle grid background */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none opacity-[0.22]"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(255,255,255,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.06) 1px, transparent 1px)",
          backgroundSize: "56px 56px",
          maskImage:
            "radial-gradient(ellipse 80% 70% at 50% 35%, #000 35%, transparent 100%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 80% 70% at 50% 35%, #000 35%, transparent 100%)",
        }}
      />

      {/* Ambient radial glows */}
      <div
        aria-hidden="true"
        className="absolute -top-24 left-1/4 h-[480px] w-[480px] rounded-full bg-primary/15 blur-[120px] pointer-events-none"
      />
      <div
        aria-hidden="true"
        className="absolute top-32 -left-24 h-[360px] w-[360px] rounded-full bg-secondary/10 blur-[110px] pointer-events-none"
      />
      <div
        aria-hidden="true"
        className="absolute top-40 right-0 h-[420px] w-[420px] rounded-full bg-purple-600/15 blur-[120px] pointer-events-none"
      />

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* 2-Column Hero */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-10 items-center">
          {/* Left Column: Copy & CTAs */}
          <div className="lg:col-span-7 flex flex-col items-start">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45 }}
              className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#161329]/90 border border-primary/35 text-[#B4AEFF] text-[11px] font-bold uppercase tracking-[0.14em] shadow-lg shadow-primary/10 backdrop-blur-md"
            >
              <Sparkles className="h-3.5 w-3.5 text-secondary" />
              <span>THE AI HACKATHON OPERATING SYSTEM</span>
            </motion.div>

            <motion.h1
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.08 }}
              className="mt-7 font-heading text-5xl sm:text-6xl xl:text-[72px] font-black tracking-[-0.03em] leading-[1.03] text-white"
            >
              Where bold ideas
              <br />
              find their
              <br />
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#8E87FF] via-[#A78BFA] to-[#C4B5FD]">
                winning team.
              </span>
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.16 }}
              className="mt-6 text-base sm:text-lg text-[#9D9DB8] max-w-xl leading-relaxed"
            >
              Discover high-signal events, build with the right people, and turn your next big idea into something the world remembers.
            </motion.p>

            <motion.div
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.24 }}
              className="mt-8 flex flex-col sm:flex-row items-stretch sm:items-center gap-4 w-full sm:w-auto"
            >
              <Link
                to={dashboardPath}
                className="px-7 h-13 py-3.5 rounded-xl bg-gradient-to-r from-[#7C5CFF] to-[#A855F7] hover:from-[#8B6FFF] hover:to-[#B469FF] text-white font-heading text-sm font-bold flex items-center justify-center gap-2 group shadow-xl shadow-primary/30 hover:shadow-primary/45 hover:-translate-y-0.5 transition-all"
              >
                <span>{isAuthenticated ? "Go to Dashboard" : "Start for Free"}</span>
                <ArrowRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
              </Link>

              <a
                href="#events"
                onClick={(e) => {
                  if (onExploreClick) {
                    e.preventDefault();
                    onExploreClick();
                  }
                }}
                className="px-7 h-13 py-3.5 rounded-xl border border-white/15 bg-[#12121D]/90 hover:bg-white/[0.07] text-white font-heading text-sm font-semibold flex items-center justify-center gap-2 backdrop-blur-md transition-all hover:border-white/30"
              >
                <Compass className="h-4 w-4 text-secondary" />
                <span>Explore Challenges</span>
              </a>
            </motion.div>
          </div>

          {/* Right Column: Live Challenge Card Preview */}
          <div className="lg:col-span-5 relative flex items-center justify-center py-6">
            <motion.div
              initial={{ opacity: 0, y: 22, rotate: -3 }}
              animate={{ opacity: 1, y: 0, rotate: -2 }}
              transition={{ duration: 0.65, delay: 0.15 }}
              className="relative w-full max-w-[390px]"
            >
              {/* Main tilted glass card */}
              <div className="relative rounded-[28px] border border-white/10 bg-[#12121E]/90 backdrop-blur-xl p-6 sm:p-7 shadow-[0_24px_80px_rgba(0,0,0,0.65)]">
                {/* Decorative corner sparkle */}
                <Sparkles
                  aria-hidden="true"
                  className="absolute -top-3 right-10 h-6 w-6 text-[#A78BFA] opacity-80"
                />

                {/* Card Header */}
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-secondary">
                    <Radio className="h-3.5 w-3.5" />
                    <span>LIVE CHALLENGE</span>
                  </span>
                  <span className="px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/25 text-emerald-400 text-[10px] font-bold uppercase tracking-wider">
                    OPEN NOW
                  </span>
                </div>

                {/* Icon box */}
                <div className="mt-7 h-16 w-16 rounded-2xl bg-[#1C1B33] border border-primary/25 flex items-center justify-center shadow-inner shadow-primary/10">
                  <Zap className="h-7 w-7 text-[#938BFF]" />
                </div>

                {/* Content */}
                <div className="mt-7">
                  <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#7E85A3]">
                    AI FOR IMPACT
                  </span>
                  <h2 className="mt-2 font-heading text-2xl sm:text-[26px] font-extrabold tracking-tight text-white">
                    Build what matters.
                  </h2>
                  <p className="mt-2 text-sm text-[#8F8FAE] leading-relaxed">
                    Create tools that make everyday life better for everyone.
                  </p>
                </div>

                {/* Meta row */}
                <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[#A5A5C2]">
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-secondary" />
                    <span>1,248 builders</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Target className="h-3.5 w-3.5 text-[#A78BFA]" />
                    <span>$25k prize pool</span>
                  </span>
                </div>

                {/* Footer */}
                <div className="mt-6 pt-5 border-t border-white/10 flex items-center justify-between">
                  <div className="flex items-center -space-x-2">
                    <span className="h-7 w-7 rounded-full bg-rose-500 border-2 border-[#12121E] flex items-center justify-center text-[10px] font-bold text-white">
                      J
                    </span>
                    <span className="h-7 w-7 rounded-full bg-emerald-500 border-2 border-[#12121E] flex items-center justify-center text-[10px] font-bold text-white">
                      M
                    </span>
                    <span className="h-7 w-7 rounded-full bg-purple-500 border-2 border-[#12121E] flex items-center justify-center text-[10px] font-bold text-white">
                      R
                    </span>
                    <span className="h-7 w-7 rounded-full bg-[#24243A] border-2 border-[#12121E] flex items-center justify-center text-[10px] font-bold text-[#C7C7E2]">
                      +9
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-[#C7C7E2]">3d 08h left</span>
                </div>
              </div>

              {/* Floating badge: Team match */}
              <motion.div
                initial={{ opacity: 0, x: -16 }}
                animate={{ opacity: 1, x: 0, y: [0, -5, 0] }}
                transition={{
                  opacity: { duration: 0.5, delay: 0.35 },
                  x: { duration: 0.5, delay: 0.35 },
                  y: { duration: 4.5, repeat: Infinity, ease: "easeInOut" },
                }}
                className="hidden sm:flex items-center gap-3 px-4 py-3 rounded-2xl bg-[#161623]/95 border border-white/10 backdrop-blur-xl shadow-2xl absolute -left-14 top-[34%]"
              >
                <div className="h-9 w-9 rounded-xl bg-secondary/15 border border-secondary/25 flex items-center justify-center">
                  <Target className="h-4 w-4 text-secondary" />
                </div>
                <div className="leading-tight">
                  <div className="text-sm font-heading font-black text-white">94%</div>
                  <div className="text-[11px] text-[#8F8FAE]">team match</div>
                </div>
              </motion.div>

              {/* Floating badge: New ideas */}
              <motion.div
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0, y: [0, 5, 0] }}
                transition={{
                  opacity: { duration: 0.5, delay: 0.45 },
                  x: { duration: 0.5, delay: 0.45 },
                  y: { duration: 5, repeat: Infinity, ease: "easeInOut" },
                }}
                className="hidden sm:flex items-center gap-3 px-4 py-3 rounded-2xl bg-[#161623]/95 border border-white/10 backdrop-blur-xl shadow-2xl absolute -right-8 -bottom-5"
              >
                <div className="h-9 w-9 rounded-xl bg-amber-500/15 border border-amber-400/25 flex items-center justify-center">
                  <Sparkles className="h-4 w-4 text-amber-400" />
                </div>
                <div className="leading-tight">
                  <div className="text-sm font-heading font-black text-white">+128</div>
                  <div className="text-[11px] text-[#8F8FAE]">new ideas</div>
                </div>
              </motion.div>
            </motion.div>
          </div>
        </div>

        {/* Bottom Stats Bar: BUILT FOR MOMENTUM */}
        <div className="mt-16 sm:mt-20">
          <div className="flex items-center gap-4 mb-6">
            <span className="text-[11px] font-heading font-bold uppercase tracking-[0.2em] text-[#8F8FAE] whitespace-nowrap">
              BUILT FOR MOMENTUM
            </span>
            <div className="h-px flex-1 bg-gradient-to-r from-white/15 to-transparent" />
          </div>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: "-40px" }}
            transition={{ duration: 0.55 }}
            className="grid grid-cols-2 lg:grid-cols-4 gap-4"
          >
            <div className="rounded-2xl border border-white/10 bg-[#0F0F19]/85 backdrop-blur-xl p-6 hover:border-white/20 transition-colors">
              <HeroCounter end={liveStats?.submissions || 4200} suffix="+" color="text-white" />
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#8F8FAE] mt-2">
                Submissions Screened
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#0F0F19]/85 backdrop-blur-xl p-6 hover:border-white/20 transition-colors">
              <HeroCounter end={liveStats?.events || 150} suffix="+" color="text-secondary" />
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#8F8FAE] mt-2">
                Live Hackathons
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#0F0F19]/85 backdrop-blur-xl p-6 hover:border-white/20 transition-colors">
              <HeroCounter end={liveStats?.users || 18500} suffix="+" color="text-[#938BFF]" />
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#8F8FAE] mt-2">
                Registered Hackers
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#0F0F19]/85 backdrop-blur-xl p-6 hover:border-white/20 transition-colors">
              <HeroCounter end={99.4} decimals={1} suffix="%" color="text-amber-400" />
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#8F8FAE] mt-2">
                AI Match Accuracy
              </div>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
};

export default HeroScrollAnimation;
