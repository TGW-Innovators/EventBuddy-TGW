import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { motion } from "framer-motion";
import {
  Sparkles,
  ArrowRight,
  Compass,
  Volume2,
  VolumeX
} from "lucide-react";

// Register ScrollTrigger plugin with GSAP
gsap.registerPlugin(ScrollTrigger);

/**
 * Animated Counter for hero stats
 */
const HeroCounter = ({ end, suffix = "", prefix = "", decimals = 0, color = "text-white" }) => {
  const [count, setCount] = useState(0);
  const ref = useRef(null);
  const started = useRef(false);

  useEffect(() => {
    let timer = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !started.current) {
          started.current = true;
          const duration = 1800;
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
      { threshold: 0.2 }
    );
    if (ref.current) observer.observe(ref.current);
    return () => {
      observer.disconnect();
      if (timer) clearInterval(timer);
    };
  }, [end]);

  return (
    <span ref={ref} className={`text-2xl sm:text-3xl font-heading font-black ${color}`}>
      {prefix}{decimals > 0 ? count.toFixed(decimals) : count.toLocaleString()}{suffix}
    </span>
  );
};

/**
 * HeroScrollAnimation Component (13-Scene 98s Master Edition)
 * 
 * Delivers a 13-scene cinematic scroll-triggered video scrubbing hero section
 * with GSAP ScrollTrigger tween proxy, 1220vh active scrub distance + 100vh buffer (1320vh total),
 * static-hold audio fade-in after user interaction, and mobile/reduced-motion fallbacks.
 */
const HeroScrollAnimation = ({
  videoSrc = "/videos/eventbuddy_scroll_hero_stitched.mp4",
  posterSrc = "/images/eventbuddy_hero_poster.jpg",
  isAuthenticated = false,
  user = null,
  liveStats = null,
  showDebugHud = false,
  onExploreClick,
}) => {
  const wrapperRef = useRef(null);
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const overlayRef = useRef(null);
  const scrollIndicatorRef = useRef(null);
  const progressBarRef = useRef(null);

  const [isVideoLoaded, setIsVideoLoaded] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [showOverlay, setShowOverlay] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [isReducedMotion, setIsReducedMotion] = useState(false);
  const [currentChapter, setCurrentChapter] = useState(1);
  const [isAudioActive, setIsAudioActive] = useState(false);

  const isStaticMode = isMobile || isReducedMotion || videoFailed;

  const hasInteractedRef = useRef(false);
  const volumeFadeRafRef = useRef(null);

  // 13 Integrated Storyline Scenes across the 98s sequence
  const chapters = [
    { id: 1, title: "Campus Night Descent", range: [0, 0.08] },
    { id: 2, title: "EventBuddy Tower Approach", range: [0.08, 0.16] },
    { id: 3, title: "Workspace Glass Penetration", range: [0.16, 0.24] },
    { id: 4, title: "Hacker Workstation Entry", range: [0.24, 0.33] },
    { id: 5, title: "Holographic UI Navigation", range: [0.33, 0.41] },
    { id: 6, title: "Laptop Lid Opening", range: [0.41, 0.49] },
    { id: 7, title: "Dashboard Loading on Screen", range: [0.49, 0.57] },
    { id: 8, title: "Dashboard UI Reveal", range: [0.57, 0.64] },
    { id: 9, title: "Face & Eye Zoom", range: [0.64, 0.72] },
    { id: 10, title: "Hackathon Auditorium Arena", range: [0.72, 0.80] },
    { id: 11, title: "Project Submission Moment", range: [0.80, 0.85] },
    { id: 12, title: "Screen Cyber Portal Warp", range: [0.85, 0.89] },
    { id: 13, title: "Stage Victory & Poster Hold", range: [0.89, 1.0] },
  ];

  // Track first user interaction for browser audio autoplay policy
  useEffect(() => {
    const handleFirstInteraction = () => {
      hasInteractedRef.current = true;
      window.removeEventListener("pointerdown", handleFirstInteraction);
      window.removeEventListener("keydown", handleFirstInteraction);
      window.removeEventListener("touchstart", handleFirstInteraction);
      window.removeEventListener("wheel", handleFirstInteraction);
    };

    window.addEventListener("pointerdown", handleFirstInteraction);
    window.addEventListener("keydown", handleFirstInteraction);
    window.addEventListener("touchstart", handleFirstInteraction);
    window.addEventListener("wheel", handleFirstInteraction);

    return () => {
      window.removeEventListener("pointerdown", handleFirstInteraction);
      window.removeEventListener("keydown", handleFirstInteraction);
      window.removeEventListener("touchstart", handleFirstInteraction);
      window.removeEventListener("wheel", handleFirstInteraction);
    };
  }, []);

  // Check viewport width & reduced-motion settings
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 768);
    };
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    setIsReducedMotion(motionQuery.matches);

    const handleMotionChange = (e) => setIsReducedMotion(e.matches);
    motionQuery.addEventListener("change", handleMotionChange);

    checkMobile();
    window.addEventListener("resize", checkMobile);

    return () => {
      window.removeEventListener("resize", checkMobile);
      motionQuery.removeEventListener("change", handleMotionChange);
    };
  }, []);

  // Audio fade helper: smoothly fade volume in/out
  const fadeAudioTo = (targetVol, durationMs = 800) => {
    const video = videoRef.current;
    if (!video) return;

    if (volumeFadeRafRef.current) {
      cancelAnimationFrame(volumeFadeRafRef.current);
    }

    const startVol = video.volume;
    const startTime = performance.now();

    if (targetVol > 0) {
      video.muted = false;
      setIsAudioActive(true);
    }

    const ramp = (now) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      const newVol = startVol + (targetVol - startVol) * progress;
      video.volume = Math.max(0, Math.min(1, newVol));

      if (progress < 1) {
        volumeFadeRafRef.current = requestAnimationFrame(ramp);
      } else {
        if (targetVol === 0) {
          video.muted = true;
          setIsAudioActive(false);
        }
      }
    };

    volumeFadeRafRef.current = requestAnimationFrame(ramp);
  };

  // GSAP ScrollTrigger Video Scrubbing Setup
  useEffect(() => {
    if (isStaticMode) {
      if (videoRef.current && !videoFailed) {
        videoRef.current.play().catch(() => {});
      }
      setShowOverlay(true);
      return;
    }

    const video = videoRef.current;
    const wrapper = wrapperRef.current;
    const container = containerRef.current;

    if (!video || !wrapper || !container) return;

    // Start video muted and at 0 volume
    video.muted = true;
    video.volume = 0;

    let targetTime = 0;
    let isSeeking = false;
    let tweenInstance = null;
    let wasInHold = false;

    // Non-blocking seek handler to prevent hardware decoder stall
    const performSeek = () => {
      if (!video || !video.duration || isNaN(video.duration)) return;
      if (!isSeeking && Math.abs(video.currentTime - targetTime) > 0.02) {
        isSeeking = true;
        try {
          video.currentTime = Math.min(Math.max(0, targetTime), video.duration - 0.01);
        } catch (e) {
          isSeeking = false;
        }
      }
    };

    const handleSeeked = () => {
      isSeeking = false;
      if (video && video.duration && Math.abs(video.currentTime - targetTime) > 0.02) {
        performSeek();
      }
    };

    video.addEventListener("seeked", handleSeeked);

    const initScrollTrigger = () => {
      if (tweenInstance) {
        tweenInstance.kill();
      }

      const videoState = { time: 0 };

      // Pin container inside 1320vh wrapper: 1220vh active scrub + 100vh transition buffer
      tweenInstance = gsap.to(videoState, {
        time: video.duration,
        ease: "none",
        scrollTrigger: {
          trigger: wrapper,
          start: "top top",
          end: "+=1220%",
          scrub: 1.2,
          pin: container,
          pinSpacing: true,
          anticipatePin: 1,
          onUpdate: (self) => {
            const progress = self.progress;
            setScrollProgress(progress);

            // Update chapter indicator (13 scenes)
            if (progress < 0.08) setCurrentChapter(1);
            else if (progress < 0.16) setCurrentChapter(2);
            else if (progress < 0.24) setCurrentChapter(3);
            else if (progress < 0.33) setCurrentChapter(4);
            else if (progress < 0.41) setCurrentChapter(5);
            else if (progress < 0.49) setCurrentChapter(6);
            else if (progress < 0.57) setCurrentChapter(7);
            else if (progress < 0.64) setCurrentChapter(8);
            else if (progress < 0.72) setCurrentChapter(9);
            else if (progress < 0.80) setCurrentChapter(10);
            else if (progress < 0.85) setCurrentChapter(11);
            else if (progress < 0.89) setCurrentChapter(12);
            else setCurrentChapter(13);

            // Trigger overlay reveal at static hold (progress >= 0.89)
            const isHold = progress >= 0.89;
            setShowOverlay(isHold);

            // Audio management: unmute + fade-in on static hold, mute during active scrubbing
            if (isHold && !wasInHold) {
              wasInHold = true;
              if (hasInteractedRef.current) {
                fadeAudioTo(0.75, 1000);
              }
            } else if (!isHold && wasInHold) {
              wasInHold = false;
              fadeAudioTo(0, 300);
            }
          },
        },
        onUpdate: () => {
          targetTime = videoState.time;
          performSeek();
        },
      });

      ScrollTrigger.refresh();
    };

    const handleMetadata = () => {
      setIsVideoLoaded(true);
      video.pause();
      initScrollTrigger();
      ScrollTrigger.refresh();
    };

    const handleVideoError = () => {
      setVideoFailed(true);
      setShowOverlay(true);
    };

    video.addEventListener("error", handleVideoError);

    if (video.error) {
      handleVideoError();
    } else if (video.readyState >= 1) {
      handleMetadata();
    } else {
      video.addEventListener("loadedmetadata", handleMetadata);
    }

    const handleResize = () => {
      ScrollTrigger.refresh();
    };
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      video.removeEventListener("seeked", handleSeeked);
      video.removeEventListener("loadedmetadata", handleMetadata);
      video.removeEventListener("error", handleVideoError);
      if (volumeFadeRafRef.current) cancelAnimationFrame(volumeFadeRafRef.current);
      if (tweenInstance) tweenInstance.kill();
      ScrollTrigger.refresh();
    };
  }, [isStaticMode, videoFailed]);

  const handleScrollDown = () => {
    if (wrapperRef.current) {
      const targetPos = wrapperRef.current.offsetTop + wrapperRef.current.offsetHeight * 0.89;
      window.scrollTo({
        top: targetPos,
        behavior: "smooth",
      });
    }
  };

  return (
    <section
      ref={wrapperRef}
      className={`relative w-full ${
        isStaticMode ? "min-h-screen" : "h-[1320vh]"
      } bg-[#0A0A0F] z-10`}
    >
      {/* Pinned Hero Viewport Container */}
      <div
        ref={containerRef}
        className={`w-full ${
          isStaticMode ? "relative min-h-screen" : "h-screen"
        } overflow-hidden flex items-center justify-center bg-[#0A0A0F]`}
      >
        {/* Background Master Video Layer */}
        <video
          ref={videoRef}
          src={videoSrc}
          poster={posterSrc}
          preload="auto"
          muted
          playsInline
          loop={isStaticMode}
          autoPlay={isStaticMode && !videoFailed}
          onError={() => {
            setVideoFailed(true);
            setShowOverlay(true);
          }}
          className="absolute inset-0 w-full h-full object-cover z-0 pointer-events-none brightness-95 contrast-105"
        />

        {/* Ambient Dark Gradient Overlays for SaaS depth & contrast */}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0A0A0F] via-transparent to-[#0A0A0F]/70 z-[1] pointer-events-none" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_rgba(124,58,237,0.08)_0%,_rgba(10,10,15,0.65)_70%,_#0A0A0F_100%)] z-[1] pointer-events-none" />

        {/* Cinematic Vignette */}
        <div className="absolute inset-0 ring-1 ring-inset ring-white/10 z-[1] pointer-events-none" />

        {/* Top HUD Chapter Indicator (Guarded behind dev/debug flag only) */}
        {showDebugHud && !isStaticMode && (
          <div className="absolute top-24 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-5 py-2 rounded-full bg-surface/80 backdrop-blur-md border border-white/10 shadow-2xl transition-opacity duration-300">
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((step) => (
                <div
                  key={step}
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    currentChapter === step
                      ? "w-5 bg-gradient-to-r from-primary to-primary-hover shadow-lg shadow-primary/50"
                      : currentChapter > step
                      ? "w-2 bg-white/40"
                      : "w-2 bg-white/10"
                  }`}
                />
              ))}
            </div>
            <span className="text-[11px] font-mono uppercase tracking-widest text-text-secondary">
              SCENE {currentChapter}/13 &bull; {chapters[currentChapter - 1]?.title}
            </span>
          </div>
        )}

        {/* Initial Scroll Cue (Visible during first 15% of scroll) */}
        {!isStaticMode && (
          <div
            ref={scrollIndicatorRef}
            style={{
              opacity: Math.max(0, 1 - scrollProgress * 7),
              transform: `translateY(${scrollProgress * 40}px)`,
            }}
            onClick={handleScrollDown}
            className="absolute bottom-10 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-3 cursor-pointer select-none group transition-opacity"
          >
            <span className="text-[11px] font-mono uppercase tracking-widest text-text-secondary group-hover:text-primary transition-colors">
              Scroll to explore
            </span>
            <div className="w-6 h-10 rounded-full border-2 border-white/20 flex items-start justify-center p-1.5 group-hover:border-primary/50 transition-colors">
              <motion.div
                animate={{ y: [0, 14, 0] }}
                transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
                className="w-1.5 h-2 rounded-full bg-primary"
              />
            </div>
          </div>
        )}

        {/* Global Progress Bar (Bottom Line) */}
        {!isStaticMode && (
          <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/5 z-30">
            <div
              ref={progressBarRef}
              style={{ width: `${scrollProgress * 100}%` }}
              className="h-full bg-gradient-to-r from-primary via-primary-hover to-secondary transition-all duration-75 shadow-lg shadow-primary/50"
            />
          </div>
        )}

        {/* ── Main Interactive Hero Overlay (Option A: Complementary overlay without duplicate H1) ── */}
        <div
          ref={overlayRef}
          className={`absolute inset-0 z-20 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col items-center justify-between py-24 sm:py-28 transition-all duration-700 ease-out pointer-events-none ${
            showOverlay || isStaticMode
              ? "opacity-100 translate-y-0"
              : "opacity-0 translate-y-6"
          }`}
        >
          {/* Top: AI Hackathon OS Badge */}
          <motion.div
            initial={{ opacity: 0, y: 15 }}
            animate={showOverlay || isStaticMode ? { opacity: 1, y: 0 } : { opacity: 0, y: 15 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-primary/15 border border-primary/30 text-primary text-[11px] font-bold uppercase tracking-wider shadow-lg shadow-primary/20 backdrop-blur-md pointer-events-auto"
          >
            <Sparkles className="h-4 w-4 animate-pulse text-secondary" />
            <span>THE AI HACKATHON OPERATING SYSTEM</span>
          </motion.div>

          {/* Center Zone: Frames the video's baked-in 3D logo & tagline, placing description and CTAs seamlessly below */}
          <div className="flex flex-col items-center justify-center w-full mt-auto mb-auto pt-24 sm:pt-28">
            {/* Subtitle / Value Proposition */}
            <motion.p
              initial={{ opacity: 0, y: 20 }}
              animate={showOverlay || isStaticMode ? { opacity: 1, y: 0 } : { opacity: 0, y: 20 }}
              transition={{ duration: 0.6, delay: 0.2 }}
              className="text-sm sm:text-base md:text-lg text-text-secondary max-w-2xl mx-auto text-center leading-relaxed backdrop-blur-[2px] rounded-xl px-4 py-1"
            >
              Automate submission screening, smart skill-based team matching, and live AI judging with Unstop-level elegance and cinematic speed.
            </motion.p>

            {/* Action CTA Buttons */}
            <motion.div
              initial={{ opacity: 0, y: 25 }}
              animate={showOverlay || isStaticMode ? { opacity: 1, y: 0 } : { opacity: 0, y: 25 }}
              transition={{ duration: 0.6, delay: 0.3 }}
              className="flex flex-col sm:flex-row items-center justify-center gap-4 mt-6 w-full sm:w-auto pointer-events-auto"
            >
              <Link
                to={isAuthenticated ? (user?.role === "organizer" ? "/organizer" : "/participant") : "/register?role=organizer"}
                className="w-full sm:w-auto px-9 h-14 btn-primary font-heading text-sm font-bold flex items-center justify-center gap-2 group shadow-xl shadow-primary/30"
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
                className="w-full sm:w-auto px-8 h-14 rounded-xl border border-white/15 bg-surface/80 hover:bg-white/10 text-white font-heading text-sm font-semibold flex items-center justify-center gap-2 backdrop-blur-md transition-all duration-300 hover:border-white/30 hover:scale-[1.02] shadow-lg shadow-black/40"
              >
                <Compass className="h-4 w-4 text-secondary" />
                <span>Explore Challenges</span>
              </a>
            </motion.div>
          </div>

          {/* Bottom Zone: Live Platform Stats Cards */}
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={showOverlay || isStaticMode ? { opacity: 1, y: 0 } : { opacity: 0, y: 30 }}
            transition={{ duration: 0.7, delay: 0.4 }}
            className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4 w-full max-w-4xl pt-6 border-t border-white/10 text-left pointer-events-auto"
          >
            <div className="glass-card bg-surface/75 border border-white/10 p-4 sm:p-5 rounded-2xl backdrop-blur-xl shadow-xl shadow-black/30">
              <HeroCounter end={liveStats?.submissions || 4200} suffix="+" color="text-white" />
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-secondary mt-1">
                Submissions Screened
              </div>
            </div>

            <div className="glass-card bg-surface/75 border border-white/10 p-4 sm:p-5 rounded-2xl backdrop-blur-xl shadow-xl shadow-black/30">
              <HeroCounter end={liveStats?.events || 150} suffix="+" color="text-secondary" />
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-secondary mt-1">
                Live Hackathons
              </div>
            </div>

            <div className="glass-card bg-surface/75 border border-white/10 p-4 sm:p-5 rounded-2xl backdrop-blur-xl shadow-xl shadow-black/30">
              <HeroCounter end={liveStats?.users || 18500} suffix="+" color="text-primary" />
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-secondary mt-1">
                Registered Hackers
              </div>
            </div>

            <div className="glass-card bg-surface/75 border border-white/10 p-4 sm:p-5 rounded-2xl backdrop-blur-xl shadow-xl shadow-black/30">
              <HeroCounter end={99.4} decimals={1} suffix="%" color="text-warning" />
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-secondary mt-1">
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
