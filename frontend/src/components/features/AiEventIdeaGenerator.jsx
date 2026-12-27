import React, { useState, useEffect } from "react";
import api from "../../services/api";
import { toast } from "react-hot-toast";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles, Zap, Bot, RefreshCw, ChevronRight, Award, Lightbulb,
  CheckCircle2, Code2, Layers, Cpu, Compass
} from "lucide-react";
import AiQuotaBadge from "./AiQuotaBadge";
import { extractAiUsage, formatAiQuotaError } from "../../utils/aiUsage";

const PRESET_THEMES = [
  { topic: "AI Healthcare & Diagnostics", category: "AI/ML" },
  { topic: "Web3 Sustainable Finance", category: "Web3" },
  { topic: "Autonomous Robotics & IoT", category: "Hardware" },
  { topic: "Cybersecurity & Zero Trust", category: "Security" },
  { topic: "EdTech & Personal Learning AI", category: "Education" }
];

const TypewriterText = ({ text, speed = 15 }) => {
  const [displayedText, setDisplayedText] = useState("");

  useEffect(() => {
    setDisplayedText("");
    if (!text) return;

    let i = 0;
    const timer = setInterval(() => {
      if (i < text.length) {
        setDisplayedText((prev) => prev + text.charAt(i));
        i++;
      } else {
        clearInterval(timer);
      }
    }, speed);

    return () => clearInterval(timer);
  }, [text, speed]);

  return <span>{displayedText}</span>;
};

const AiEventIdeaGenerator = () => {
  const [topic, setTopic] = useState("");
  const [category, setCategory] = useState("AI/ML");
  const [isGenerating, setIsGenerating] = useState(false);
  const [blueprint, setBlueprint] = useState(null);
  const [aiUsage, setAiUsage] = useState(null);

  const handleGenerate = async (presetTopic = null, presetCategory = null) => {
    const finalTopic = presetTopic || topic;
    const finalCategory = presetCategory || category;

    if (!finalTopic.trim()) {
      toast.error("Please enter a hackathon theme or select a preset.", { style: { background: '#12121A', color: '#fff', border: '1px solid rgba(255,255,255,0.1)' } });
      return;
    }

    try {
      setIsGenerating(true);
      setBlueprint(null);
      const res = await api.post("/events/ai-generate-idea", {
        topic: finalTopic,
        category: finalCategory
      });

      const usage = extractAiUsage(res);
      if (usage) setAiUsage(usage);

      if (res.data?.success && res.data.idea) {
        setBlueprint(res.data.idea);
        toast.success("Hackathon blueprint generated!", { style: { background: '#12121A', color: '#fff', border: '1px solid rgba(255,255,255,0.1)' } });
      }
    } catch (err) {
      const usage = extractAiUsage(err);
      if (usage) setAiUsage(usage);
      if (err.response?.status !== 429) {
        toast.error(formatAiQuotaError(err, "AI Blueprint generation failed."), { style: { background: '#12121A', color: '#fff', border: '1px solid rgba(255,255,255,0.1)' } });
      }
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <section id="ai-generator" className="py-24 px-4 relative z-20 bg-background bg-dots border-t border-white/5">
      <div className="max-w-5xl mx-auto space-y-10">
        
        {/* Section Header */}
        <div className="text-center space-y-4">
          <motion.div 
            initial={{ opacity: 0, y: 10 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-primary/10 border border-primary/20 text-primary text-[11px] font-bold uppercase tracking-wider"
          >
            <Sparkles className="h-4 w-4" />
            <span>INSTANT AI HACKATHON BLUEPRINT GENERATOR</span>
          </motion.div>
          <motion.h2 
            initial={{ opacity: 0, y: 10 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: 0.1 }}
            className="font-heading text-3xl sm:text-4xl md:text-5xl font-extrabold tracking-tight text-text-primary"
          >
            Architect Your Next Challenge in <span className="neon-text">Seconds</span>
          </motion.h2>
          <motion.p 
            initial={{ opacity: 0, y: 10 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: 0.2 }}
            className="font-sans text-text-secondary text-sm md:text-base max-w-2xl mx-auto"
          >
            Type any theme or domain to generate AI-curated hackathon tracks, problem statements, suggested tech stacks, and prize structures.
          </motion.p>
        </div>

        {/* Generator Input Box */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ delay: 0.3 }}
          className="glass-next-gen bg-surface/90 border border-white/10 shadow-2xl rounded-3xl p-6 sm:p-8 space-y-6"
        >
          <div className="flex flex-col md:flex-row gap-3">
            <div className="flex-1 relative">
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleGenerate(); }}
                placeholder="e.g. AI-driven Climate Resilience, Quantum Cryptography..."
                className="w-full bg-background border border-white/10 rounded-2xl px-5 py-4 text-sm text-text-primary placeholder-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all font-sans"
                disabled={isGenerating}
              />
            </div>
            
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="bg-background border border-white/10 rounded-2xl px-4 py-4 text-sm text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/50 font-sans cursor-pointer"
              disabled={isGenerating}
            >
              <option value="AI/ML">AI / Machine Learning</option>
              <option value="Web3">Web3 / Blockchain</option>
              <option value="FinTech">FinTech & Payments</option>
              <option value="Healthcare">Healthcare & Biotech</option>
              <option value="Open Innovation">Open Innovation</option>
            </select>

            <button
              onClick={() => handleGenerate()}
              disabled={isGenerating}
              className="btn-primary flex items-center justify-center gap-2 disabled:opacity-50 transition-all shrink-0 py-4 px-8 font-heading"
            >
              {isGenerating ? (
                <><RefreshCw className="h-4 w-4 animate-spin" /><span>Generating...</span></>
              ) : (
                <><Bot className="h-4 w-4" /><span>Generate Blueprint</span></>
              )}
            </button>
          </div>

          {/* Quick Presets */}
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <span className="font-sans text-[11px] font-bold uppercase tracking-wider text-text-secondary mr-2 flex items-center gap-1">
              <Compass className="h-3.5 w-3.5" /> Popular Themes:
            </span>
            {PRESET_THEMES.map((preset) => (
              <button
                key={preset.topic}
                onClick={() => {
                  setTopic(preset.topic);
                  setCategory(preset.category);
                  handleGenerate(preset.topic, preset.category);
                }}
                disabled={isGenerating}
                className="px-3.5 py-1.5 bg-white/[0.03] hover:bg-primary/10 border border-white/10 hover:border-primary/30 rounded-xl text-xs text-text-secondary hover:text-primary transition-all font-sans font-medium"
              >
                + {preset.topic}
              </button>
            ))}
          </div>

          <AiQuotaBadge aiUsage={aiUsage} />
        </motion.div>

        {/* Blueprint Output Area */}
        <AnimatePresence>
          {isGenerating && (
            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="glass-next-gen p-10 border border-primary/20 bg-surface/60 rounded-3xl text-center space-y-5"
            >
              <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/20 text-primary border border-primary/30 animate-pulse relative">
                <div className="absolute inset-0 bg-primary/20 rounded-2xl animate-ping opacity-75"></div>
                <Sparkles className="h-6 w-6 animate-spin-slow" />
              </div>
              <h4 className="font-heading text-lg font-bold text-text-primary">AI Hackathon Architect at Work...</h4>
              <p className="font-sans text-sm text-text-secondary">Drafting tracks, challenge statements, and tech stacks using OpenRouter GPT-4o-mini...</p>
            </motion.div>
          )}

          {blueprint && !isGenerating && (
            <motion.div
              initial={{ opacity: 0, scale: 0.98, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.5, ease: [0.25, 0.46, 0.45, 0.94] }}
              className="glass-next-gen p-6 sm:p-10 border border-secondary/30 bg-surface/90 rounded-3xl space-y-8 shadow-2xl relative overflow-hidden"
            >
              <div className="absolute -top-10 -right-10 p-6 opacity-[0.03] pointer-events-none">
                <Bot className="h-64 w-64 text-secondary" />
              </div>

              {/* Title & Tagline with Typewriter Effect */}
              <div className="border-b border-white/10 pb-6 space-y-3 relative z-10">
                <div className="flex items-center gap-3">
                  <span className="px-3.5 py-1 bg-secondary/10 border border-secondary/20 text-secondary text-[11px] font-bold rounded-full uppercase tracking-wider">
                    {blueprint.suggestedCategory || "Category AI"}
                  </span>
                  <span className="text-xs text-text-secondary font-sans uppercase tracking-wider">Generated Blueprint</span>
                </div>
                <h3 className="font-heading text-3xl sm:text-4xl font-extrabold text-text-primary leading-tight">
                  <TypewriterText text={blueprint.title} speed={25} />
                </h3>
                <p className="font-sans text-base font-semibold text-secondary italic">
                  "<TypewriterText text={blueprint.tagline} speed={20} />"
                </p>
                <p className="font-sans text-sm text-text-secondary leading-relaxed pt-2 max-w-3xl">
                  {blueprint.description}
                </p>
              </div>

              {/* Tracks Grid */}
              <div className="space-y-5 relative z-10">
                <h4 className="font-sans text-xs font-extrabold uppercase tracking-widest text-text-secondary flex items-center gap-2">
                  <Layers className="h-4 w-4 text-primary" /> Suggested Challenge Tracks
                </h4>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  {blueprint.tracks?.map((track, idx) => (
                    <motion.div 
                      key={idx} 
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: idx * 0.1 + 0.3 }}
                      className="bg-background/60 border border-white/5 p-5 rounded-2xl space-y-3 hover:border-primary/30 hover:bg-background transition-all duration-300"
                    >
                      <h5 className="font-heading font-bold text-sm text-text-primary flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full bg-secondary shadow-[0_0_10px_rgba(0,212,255,0.5)]" />
                        {track.name}
                      </h5>
                      <p className="font-sans text-xs text-text-secondary leading-relaxed">{track.problemStatement}</p>
                      
                      {track.techStack && (
                        <div className="flex flex-wrap gap-2 pt-2">
                          {track.techStack.map((tech) => (
                            <span key={tech} className="px-2.5 py-1 bg-primary/10 border border-primary/20 text-primary text-[10px] font-bold rounded-lg font-sans">
                              {tech}
                            </span>
                          ))}
                        </div>
                      )}
                    </motion.div>
                  ))}
                </div>
              </div>

              {/* Recommended Prizes & Pro Tips */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t border-white/10 pt-6 relative z-10">
                {blueprint.recommendedPrizes && (
                  <motion.div 
                    initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 }}
                    className="space-y-3"
                  >
                    <h4 className="font-sans text-xs font-extrabold uppercase tracking-widest text-text-secondary flex items-center gap-2">
                      <Award className="h-4 w-4 text-warning" /> Recommended Prizes
                    </h4>
                    <ul className="space-y-2">
                      {blueprint.recommendedPrizes.map((p, idx) => (
                        <li key={idx} className="font-sans text-sm text-text-secondary flex items-start gap-2.5">
                          <CheckCircle2 className="h-4 w-4 text-success shrink-0 mt-0.5" />
                          <span>{p}</span>
                        </li>
                      ))}
                    </ul>
                  </motion.div>
                )}

                {blueprint.proTips && (
                  <motion.div 
                    initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.7 }}
                    className="space-y-3"
                  >
                    <h4 className="font-sans text-xs font-extrabold uppercase tracking-widest text-text-secondary flex items-center gap-2">
                      <Lightbulb className="h-4 w-4 text-secondary" /> Organizer Pro Tips
                    </h4>
                    <ul className="space-y-2">
                      {blueprint.proTips.map((tip, idx) => (
                        <li key={idx} className="font-sans text-sm text-text-secondary flex items-start gap-2.5">
                          <span className="text-primary font-bold mt-0.5">•</span>
                          <span>{tip}</span>
                        </li>
                      ))}
                    </ul>
                  </motion.div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
};

export default AiEventIdeaGenerator;
