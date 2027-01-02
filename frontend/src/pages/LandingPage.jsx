import React, { useState, useEffect, useRef } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import api from "../services/api";
import { toast } from "react-hot-toast";
import { motion, AnimatePresence } from "framer-motion";
import Navbar from "../components/layout/Navbar";
import HeroScrollAnimation from "../components/HeroScrollAnimation";
import FloatingAuthPrompt from "../components/features/FloatingAuthPrompt";
import AiEventIdeaGenerator from "../components/features/AiEventIdeaGenerator";
import Lenis from "lenis";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import {
  Zap, Sparkles, MapPin, Calendar, Layers, ArrowRight,
  Bot, Search, Globe, CheckCircle, ArrowUpRight,
  Code2, Users, Target, ExternalLink
} from "lucide-react";

// ─── Animated counter (no external dep) ─────────────────────────────────────
const AnimatedStat = ({ end, suffix = "", prefix = "", decimals = 0, color = "text-white" }) => {
  const [count, setCount] = useState(0);
  const ref = useRef(null);
  const started = useRef(false);

  useEffect(() => {
    let timer = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !started.current) {
          started.current = true;
          const duration = 2000;
          const steps = 60;
          const increment = end / steps;
          let current = 0;
          timer = setInterval(() => {
            current += increment;
            if (current >= end) {
              setCount(end);
              clearInterval(timer);
            } else {
              setCount(Math.floor(current));
            }
          }, duration / steps);
        }
      },
      { threshold: 0.5 }
    );
    if (ref.current) observer.observe(ref.current);
    return () => {
      observer.disconnect();
      if (timer) clearInterval(timer);
    };
  }, [end]);

  return (
    <span ref={ref} className={`text-3xl font-heading font-black ${color}`}>
      {prefix}{decimals > 0 ? count.toFixed(decimals) : count.toLocaleString()}{suffix}
    </span>
  );
};

// ─── Testimonials ────────────────────────────────────────────────────────────
const TESTIMONIALS = [
  { name: "Alex Rivera", role: "DevRel at TechCorp", text: "EventBuddy completely changed how we run our internal hackathons. The AI screening saved us weeks of work.", avatar: "A" },
  { name: "Sarah Chen", role: "Student Hacker", text: "Finding a team was seamless. The skill-matching algorithm put me with the exact frontend dev I needed.", avatar: "S" },
  { name: "Marcus Johnson", role: "Community Lead", text: "The automated form generation and PDF parsing is pure magic. Easiest hackathon setup ever.", avatar: "M" },
  { name: "Priya Patel", role: "Startup Founder", text: "We found our founding engineer through a hackathon hosted on EventBuddy OS. Incredible talent pool.", avatar: "P" },
  { name: "David Kim", role: "Open Source Contributor", text: "Clean UI, super fast submissions, and transparent judging criteria. Best hackathon platform.", avatar: "D" },
];

// ─── Main Component ──────────────────────────────────────────────────────────
const LandingPage = () => {
  const { isAuthenticated, user } = useAuth();
  const location = useLocation();

  const [events, setEvents] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");

  const [liveStats, setLiveStats] = useState(null);

  const fetchPublicEvents = async () => {
    try {
      setIsLoading(true);
      const res = await api.get("/events");
      if (res.data && res.data.success) {
        setEvents(res.data.events);
      }
    } catch (err) {
      toast.error("Failed to load featured events.");
    } finally {
      setIsLoading(false);
    }
  };

  const fetchLiveStats = async () => {
    try {
      const res = await api.get("/stats");
      if (res.data && res.data.success) {
        setLiveStats(res.data.stats);
      }
    } catch (_) {
      // Silently fail - stats will show 0 values which is fine
    }
  };

  useEffect(() => {
    fetchPublicEvents();
    fetchLiveStats();

    // Initialize Lenis smooth scroll engine
    const lenis = new Lenis({
      duration: 1.2,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      orientation: "vertical",
      smoothWheel: true,
      wheelMultiplier: 0.85,
      touchMultiplier: 1.5,
    });

    // Synchronize Lenis scroll updates with GSAP ScrollTrigger
    lenis.on("scroll", ScrollTrigger.update);

    const tickerCallback = (time) => {
      lenis.raf(time * 1000);
    };
    gsap.ticker.add(tickerCallback);
    gsap.ticker.lagSmoothing(0);

    return () => {
      gsap.ticker.remove(tickerCallback);
      lenis.destroy();
    };
  }, []);

  useEffect(() => {
    if (!location.hash) return;
    const targetId = location.hash.slice(1);
    const timer = setTimeout(() => {
      const el = document.getElementById(targetId);
      if (el) el.scrollIntoView({ behavior: "smooth" });
    }, 100);
    return () => clearTimeout(timer);
  }, [location.hash]);

  const formatDate = (dateStr) => {
    if (!dateStr) return "TBD";
    return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const getRegistrationStatus = (ev) => {
    const now = new Date();
    const start = ev.registrationStart ? new Date(ev.registrationStart) : null;
    const end = ev.registrationEnd ? new Date(ev.registrationEnd) : null;
    if (start && now < start) return { text: "Opening Soon", color: "text-warning bg-warning/10 border-warning/20" };
    if (end && now > end) return { text: "Closed", color: "text-error bg-error/10 border-error/20" };
    return { text: "Open", color: "text-success bg-success/10 border-success/20" };
  };

  const filteredEvents = events.filter((ev) => {
    const matchesSearch =
      ev.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      ev.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
      ev.category.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory = categoryFilter === "all" || ev.category === categoryFilter;
    return matchesSearch && matchesCategory;
  });

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: { opacity: 1, transition: { staggerChildren: 0.15 } },
  };
  const itemVariants = {
    hidden: { opacity: 0, y: 30 },
    visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.25, 0.46, 0.45, 0.94] } },
  };

  return (
    <div className="min-h-screen bg-background text-text-primary relative overflow-x-hidden font-sans">

      {/* ── Navbar ── */}
      <Navbar />

      {/* ── Scroll-Triggered Hero Section ── */}
      <HeroScrollAnimation
        isAuthenticated={isAuthenticated}
        user={user}
        liveStats={liveStats}
        onExploreClick={() => {
          const el = document.getElementById("events");
          if (el) el.scrollIntoView({ behavior: "smooth" });
        }}
      />

      {/* ── AI Generator ── */}
      <AiEventIdeaGenerator />

      {/* ── Featured Events ── */}
      <section id="events" className="py-24 px-4 relative z-10 max-w-7xl mx-auto border-t border-white/5">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-6 mb-12 border-b border-white/10 pb-8">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-secondary/10 border border-secondary/20 text-secondary text-[10px] font-bold uppercase tracking-wider mb-3">
              <Calendar className="h-3.5 w-3.5" />
              <span>EXPLORE CHALLENGES</span>
            </div>
            <h2 className="font-heading text-4xl font-extrabold tracking-tight">Featured Hackathons</h2>
            <p className="text-text-secondary text-sm mt-2">Join top-tier virtual and in-person hackathons hosted on EventBuddy OS</p>
          </div>

          <div className="flex flex-col sm:flex-row gap-4 w-full md:w-auto">
            <div className="relative flex-1 sm:w-64">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-text-secondary" />
              <input
                type="text"
                placeholder="Search events..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-surface border border-white/10 rounded-xl pl-11 pr-4 py-3 text-sm text-text-primary placeholder-text-secondary focus:outline-none focus:border-primary transition-all"
              />
            </div>

            <div className="flex overflow-x-auto gap-1 bg-surface p-1 rounded-xl border border-white/10 no-scrollbar">
              {["all", "hackathon", "workshop", "conference"].map((cat) => (
                <button
                  key={cat}
                  onClick={() => setCategoryFilter(cat)}
                  className={`px-4 py-2 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-all whitespace-nowrap ${
                    categoryFilter === cat
                      ? "bg-gradient-to-r from-primary to-primary-hover text-white shadow-md"
                      : "text-text-secondary hover:text-text-primary hover:bg-white/5"
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-96 bg-surface/50 border border-white/5 animate-pulse rounded-[24px]" />
            ))}
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="text-center py-20 bg-surface/30 border border-white/5 rounded-[32px]">
            <Bot className="h-16 w-16 text-text-secondary mx-auto mb-5 opacity-50" />
            <h3 className="font-heading text-xl font-bold text-text-primary">No matching events found</h3>
            <p className="text-sm text-text-secondary mt-2">Try resetting filters or searching for another keyword.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredEvents.map((ev, index) => {
              const status = getRegistrationStatus(ev);
              return (
                <motion.div
                  key={ev._id}
                  initial={{ opacity: 0, y: 20 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, margin: "-50px" }}
                  transition={{ delay: index * 0.08 }}
                  whileHover={{ y: -6, scale: 1.01 }}
                  className="bg-surface border border-white/5 hover:border-primary/30 rounded-[32px] p-8 flex flex-col justify-between group transition-all duration-500 hover:shadow-2xl hover:shadow-primary/10"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-6">
                      <span className="px-3.5 py-1 bg-primary/10 border border-primary/20 text-primary text-[10px] font-bold uppercase tracking-widest rounded-full">
                        {ev.category}
                      </span>
                      <span className={`px-3 py-1 border text-[10px] font-bold uppercase tracking-widest rounded-full ${status.color}`}>
                        {status.text}
                      </span>
                    </div>

                    <h3 className="font-heading text-xl font-extrabold text-white group-hover:text-primary transition-colors line-clamp-2">
                      {ev.title}
                    </h3>
                    <p className="text-sm text-text-secondary mt-3 line-clamp-2 leading-relaxed">
                      {ev.description}
                    </p>

                    <div className="mt-6 flex flex-wrap gap-3 text-xs font-medium text-text-secondary">
                      <div className="flex items-center gap-1.5 bg-background px-3 py-1.5 rounded-lg border border-white/5">
                        <Calendar className="h-3.5 w-3.5 text-primary" />
                        <span>{formatDate(ev.eventStart)}</span>
                      </div>
                      <div className="flex items-center gap-1.5 bg-background px-3 py-1.5 rounded-lg border border-white/5">
                        <MapPin className="h-3.5 w-3.5 text-secondary" />
                        <span className="capitalize">{ev.eventType}</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-8 pt-5 border-t border-white/5 flex items-center justify-between">
                    <span className="text-xs text-text-secondary font-bold flex items-center gap-1.5">
                      <Users className="h-4 w-4" />
                      {ev.allowTeam ? `Teams up to ${ev.maxTeamSize}` : "Solo Entry"}
                    </span>
                    <Link
                      to={`/events/${ev._id}`}
                      className="h-10 w-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-text-primary group-hover:bg-primary group-hover:border-primary group-hover:text-white transition-all duration-300 group-hover:rotate-45 transform"
                    >
                      <ArrowUpRight className="h-5 w-5" />
                    </Link>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── How It Works ── */}
      <section id="about" className="py-24 px-4 relative z-10 bg-surface/40 border-y border-white/5">
        <div className="max-w-7xl mx-auto">
          <div className="text-center max-w-3xl mx-auto mb-20 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-warning/10 border border-warning/20 text-warning text-[10px] font-bold uppercase tracking-widest">
              <Layers className="h-3.5 w-3.5" />
              <span>THE WORKFLOW</span>
            </div>
            <h2 className="font-heading text-4xl font-extrabold tracking-tight">How EventBuddy OS Works</h2>
            <p className="text-text-secondary text-base">Three steps to launch, screen, and judge hackathons at scale.</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {[
              { num: "01", title: "Create & Configure", desc: "Set up your hackathon, challenge tracks, and AI-powered custom forms in under 5 minutes.", icon: <Code2 className="h-6 w-6 text-primary" /> },
              { num: "02", title: "Match & Submit", desc: "Participants build teams with AI skill matching, submit deliverables, and track real-time status.", icon: <Target className="h-6 w-6 text-secondary" /> },
              { num: "03", title: "AI Screening", desc: "OpenRouter GPT-4o parses deliverables, generates scores, and ranks top submissions instantly.", icon: <Bot className="h-6 w-6 text-warning" /> },
            ].map((step, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 20 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.2 }}
                className="bg-surface p-10 rounded-[32px] border border-white/5 hover:border-primary/20 space-y-6 relative overflow-hidden group"
              >
                <div className="absolute top-0 right-0 p-8 text-8xl font-black text-white/[0.02] pointer-events-none font-heading group-hover:text-primary/[0.04] transition-colors">
                  {step.num}
                </div>
                <div className="h-14 w-14 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center group-hover:scale-110 transition-transform">
                  {step.icon}
                </div>
                <h3 className="font-heading text-2xl font-bold text-text-primary">{step.title}</h3>
                <p className="text-sm text-text-secondary leading-relaxed">{step.desc}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Testimonials Marquee ── */}
      <section className="py-24 border-b border-white/5 overflow-hidden">
        <div className="text-center mb-12 px-4">
          <h2 className="font-heading text-3xl font-extrabold">Loved by Organizers &amp; Hackers</h2>
          <p className="text-text-secondary text-sm mt-2">Trusted by thousands of developers, teams, and organizers.</p>
        </div>
        <div className="relative flex overflow-hidden">
          <div className="flex gap-6 animate-marquee whitespace-nowrap">
            {[...TESTIMONIALS, ...TESTIMONIALS].map((t, i) => (
              <div key={i} className="w-80 bg-surface border border-white/5 p-6 rounded-3xl shrink-0 inline-block">
                <p className="text-sm text-text-secondary leading-relaxed whitespace-normal italic">"{t.text}"</p>
                <div className="flex items-center gap-3 mt-5">
                  <div className="h-10 w-10 rounded-full bg-gradient-to-br from-primary to-secondary flex items-center justify-center font-bold text-white text-sm shrink-0">
                    {t.avatar}
                  </div>
                  <div>
                    <div className="font-bold text-text-primary text-sm">{t.name}</div>
                    <div className="text-[10px] text-text-secondary uppercase tracking-widest">{t.role}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer className="relative z-10 bg-[#08080E] overflow-hidden pt-16 sm:pt-20 pb-10">
        {/* Top gradient hairline */}
        <div
          aria-hidden="true"
          className="absolute top-0 left-0 right-0 h-[1.5px] bg-gradient-to-r from-secondary/60 via-[#7C5CFF]/80 to-purple-500/35"
        />

        {/* Ambient bottom watermark glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 left-[28%] h-72 w-72 rounded-full bg-[#7C5CFF]/25 blur-[95px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 right-[18%] h-72 w-72 rounded-full bg-secondary/20 blur-[95px]"
        />

        {/* Subtle giant EventBuddy watermark */}
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute bottom-[-0.14em] left-1/2 -translate-x-1/2 w-full text-center font-heading font-black tracking-[-0.04em] leading-none text-white/[0.04] whitespace-nowrap"
          style={{ fontSize: "clamp(4.5rem, 16vw, 14.5rem)" }}
        >
          EventBuddy
        </div>

        <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-10 lg:gap-12 pb-16 sm:pb-20">
            {/* Brand column */}
            <div className="sm:col-span-2 lg:col-span-4 space-y-5">
              <Link to="/" className="inline-flex items-center gap-3 group">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#38BDF8] via-[#6C63FF] to-[#A855F7] shadow-lg shadow-primary/25 group-hover:scale-105 transition-transform">
                  <Zap className="h-5 w-5 text-white" />
                </div>
                <span className="font-heading font-extrabold text-2xl tracking-tight text-white">
                  Event<span className="text-[#9B87FF]">Buddy</span>
                </span>
              </Link>

              <p className="text-sm text-[#8F8FAE] leading-relaxed max-w-xs">
                The premier operating system for hosting next-generation AI hackathons, seminars, and developer challenges.
              </p>

              <div className="flex items-center gap-2.5 pt-1">
                <a
                  href="#"
                  aria-label="Website"
                  className="h-9 w-9 rounded-full bg-white/[0.02] border border-white/10 flex items-center justify-center text-[#8F8FAE] hover:text-white hover:border-primary/50 hover:bg-primary/10 transition-colors"
                >
                  <Globe className="h-4 w-4" />
                </a>
                <a
                  href="#"
                  aria-label="External Link"
                  className="h-9 w-9 rounded-full bg-white/[0.02] border border-white/10 flex items-center justify-center text-[#8F8FAE] hover:text-white hover:border-primary/50 hover:bg-primary/10 transition-colors"
                >
                  <ExternalLink className="h-4 w-4" />
                </a>
              </div>
            </div>

            {/* Platform */}
            <div className="lg:col-span-3 lg:pl-6">
              <h4 className="font-heading font-bold text-white text-sm mb-5">Platform</h4>
              <ul className="space-y-3.5 text-sm text-[#8F8FAE]">
                <li><a href="#events" className="hover:text-white transition-colors">Explore Hackathons</a></li>
                <li><a href="#ai-generator" className="hover:text-white transition-colors">AI Idea Generator</a></li>
                <li><Link to="/register?role=organizer" className="hover:text-white transition-colors">Host an Event</Link></li>
              </ul>
            </div>

            {/* Resources */}
            <div className="lg:col-span-3">
              <h4 className="font-heading font-bold text-white text-sm mb-5">Resources</h4>
              <ul className="space-y-3.5 text-sm text-[#8F8FAE]">
                <li><a href="#" className="hover:text-white transition-colors">Documentation</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Organizer Guide</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Blog</a></li>
              </ul>
            </div>

            {/* Company */}
            <div className="lg:col-span-2">
              <h4 className="font-heading font-bold text-white text-sm mb-5">Company</h4>
              <ul className="space-y-3.5 text-sm text-[#8F8FAE]">
                <li><a href="#" className="hover:text-white transition-colors">About Us</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Privacy Policy</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Terms of Service</a></li>
              </ul>
            </div>
          </div>

          {/* Bottom bar */}
          <div className="border-t border-white/10 pt-7 pb-3 flex flex-col sm:flex-row justify-between items-center gap-4 text-xs text-[#8F8FAE]">
            <p>&copy; {new Date().getFullYear()} EventBuddy Inc. All rights reserved.</p>
            <div className="flex items-center gap-1.5">
              <span>Built with</span>
              <Sparkles className="h-3.5 w-3.5 text-[#9B87FF]" />
              <span>for the developer community.</span>
            </div>
          </div>
        </div>
      </footer>

      {/* ── Floating Auth Prompt ── */}
      <FloatingAuthPrompt />
    </div>
  );
};

export default LandingPage;
