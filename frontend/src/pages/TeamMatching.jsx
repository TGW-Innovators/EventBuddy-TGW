import React, { useState, useEffect, useContext, useRef, useCallback } from "react";
import { useParams, Link } from "react-router-dom";
import api from "../services/api";
import { loadTeamMatchingData, loadTeamSeekersPage } from "../services/matchingService";
import { AuthContext } from "../context/AuthContext";
import { toast } from "react-hot-toast";
import {
  Users, Sparkles, ArrowLeft, Plus, X, Search, Zap, Star,
  ChevronRight, UserPlus, Code, Shield, RefreshCw, Award
} from "lucide-react";

const SKILL_SUGGESTIONS = [
  "React", "Node.js", "Python", "Machine Learning", "UI/UX Design",
  "Flutter", "Firebase", "MongoDB", "PostgreSQL", "TypeScript",
  "DevOps", "Docker", "Blockchain", "IoT", "Data Science",
  "Java", "Go", "Rust", "Swift", "Figma", "AWS", "GCP"
];

const TeamMatching = () => {
  const { eventId } = useParams();
  const { user } = useContext(AuthContext);

  // States
  const [loading, setLoading] = useState(true);
  const [myRequest, setMyRequest] = useState(null);
  const [seekers, setSeekers] = useState([]);
  const [requestError, setRequestError] = useState(null);
  const [seekersError, setSeekersError] = useState(null);
  const [filters, setFilters] = useState({ skill: "", lookingFor: "", experience: "", preferredTrack: "" });
  const [debouncedFilters, setDebouncedFilters] = useState(filters);
  const [pagination, setPagination] = useState(null);
  const [moreLoading, setMoreLoading] = useState(false);
  const [suggestions, setSuggestions] = useState(null);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const activeControllerRef = useRef(null);
  const moreControllerRef = useRef(null);
  const requestVersionRef = useRef(0);
  const previousEventIdRef = useRef(eventId);

  // Profile form
  const [showProfileForm, setShowProfileForm] = useState(false);
  const [skills, setSkills] = useState([]);
  const [lookingFor, setLookingFor] = useState([]);
  const [experience, setExperience] = useState("intermediate");
  const [bio, setBio] = useState("");
  const [preferredTrack, setPreferredTrack] = useState("");
  const [saving, setSaving] = useState(false);

  // Skill/Looking input
  const [skillInput, setSkillInput] = useState("");
  const [lookingInput, setLookingInput] = useState("");

  const resetEventState = useCallback(() => {
    setMyRequest(null);
    setSeekers([]);
    setSuggestions(null);
    setShowProfileForm(false);
    setSkills([]);
    setLookingFor([]);
    setExperience("intermediate");
    setBio("");
    setPreferredTrack("");
    setRequestError(null);
    setSeekersError(null);
  }, []);

  const fetchData = useCallback(async ({ reset = false } = {}) => {
    activeControllerRef.current?.abort();
    moreControllerRef.current?.abort();
    const controller = new AbortController();
    const requestVersion = ++requestVersionRef.current;
    activeControllerRef.current = controller;
    moreControllerRef.current = null;
    setMoreLoading(false);

    if (reset) {
      resetEventState();
    } else {
      setRequestError(null);
      setSeekersError(null);
    }
    setLoading(true);

    try {
      await loadTeamMatchingData(eventId, {
        signal: controller.signal,
        page: 1,
        limit: 20,
        filters: Object.fromEntries(Object.entries(debouncedFilters).filter(([, value]) => value.trim())),
        onMyRequest: (r) => {
          if (requestVersion !== requestVersionRef.current) return;
          setMyRequest(r);
          setSkills(r?.skills || []);
          setLookingFor(r?.lookingFor || []);
          setExperience(r?.experience || "intermediate");
          setBio(r?.bio || "");
          setPreferredTrack(r?.preferredTrack || "");
        },
        onMyRequestError: (err) => {
          if (requestVersion !== requestVersionRef.current) return;
          setRequestError(err?.response?.data?.message || err?.message || "Failed to load your team-seeking profile.");
        },
        onSeekers: (list, pageInfo) => {
          if (requestVersion !== requestVersionRef.current) return;
          setSeekers(list);
          setPagination(pageInfo || null);
        },
        onSeekersError: (err) => {
          if (requestVersion !== requestVersionRef.current) return;
          setSeekersError(err?.response?.data?.message || err?.message || "Failed to load active team seekers.");
        },
      });
    } finally {
      if (!controller.signal.aborted && requestVersion === requestVersionRef.current && activeControllerRef.current === controller) {
        setLoading(false);
      }
    }
  }, [eventId, resetEventState, debouncedFilters]);

  useEffect(() => {
    if (JSON.stringify(filters) === JSON.stringify(debouncedFilters)) return undefined;
    const timeout = setTimeout(() => setDebouncedFilters(filters), 300);
    return () => clearTimeout(timeout);
  }, [filters, debouncedFilters]);

  useEffect(() => {
    if (JSON.stringify(filters) === JSON.stringify(debouncedFilters)) return;
    requestVersionRef.current += 1;
    activeControllerRef.current?.abort();
    moreControllerRef.current?.abort();
    activeControllerRef.current = null;
    moreControllerRef.current = null;
    setSeekers([]);
    setPagination(null);
    setSeekersError(null);
    setLoading(true);
    setMoreLoading(false);
  }, [filters, debouncedFilters]);

  useEffect(() => {
    const reset = previousEventIdRef.current !== eventId;
    previousEventIdRef.current = eventId;
    fetchData({ reset });
    return () => {
      requestVersionRef.current += 1;
      activeControllerRef.current?.abort();
      moreControllerRef.current?.abort();
    };
  }, [fetchData]);

  const handleLoadMore = async () => {
    if (!pagination?.hasMore || moreLoading || JSON.stringify(filters) !== JSON.stringify(debouncedFilters)) return;
    const requestVersion = requestVersionRef.current;
    const controller = new AbortController();
    moreControllerRef.current?.abort();
    moreControllerRef.current = controller;
    setMoreLoading(true);
    setSeekersError(null);
    try {
      const nextPage = (pagination.page || 1) + 1;
      const result = await loadTeamSeekersPage(eventId, {
        page: nextPage,
        limit: pagination.limit || 20,
        filters: Object.fromEntries(Object.entries(debouncedFilters).filter(([, value]) => value.trim())),
        signal: controller.signal,
      });
      if (controller.signal.aborted || requestVersion !== requestVersionRef.current) return;
      setSeekers((current) => [...current, ...(result.seekers || [])]);
      setPagination(result.pagination || null);
    } catch (err) {
      if (controller.signal.aborted || requestVersion !== requestVersionRef.current) return;
      setSeekersError(err?.response?.data?.message || err?.message || "Failed to load more seekers.");
    } finally {
      if (requestVersion === requestVersionRef.current && moreControllerRef.current === controller) {
        moreControllerRef.current = null;
        setMoreLoading(false);
      }
    }
  };

  const handleAddSkill = (val, type) => {
    const trimmed = val.trim();
    if (!trimmed) return;
    if (type === "skill" && !skills.includes(trimmed)) {
      setSkills([...skills, trimmed]);
      setSkillInput("");
    }
    if (type === "looking" && !lookingFor.includes(trimmed)) {
      setLookingFor([...lookingFor, trimmed]);
      setLookingInput("");
    }
  };

  const handleRemoveTag = (val, type) => {
    if (type === "skill") setSkills(skills.filter(s => s !== val));
    if (type === "looking") setLookingFor(lookingFor.filter(s => s !== val));
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    if (skills.length === 0) {
      toast.error("Add at least one skill.");
      return;
    }

    try {
      setSaving(true);
      const res = await api.post(`/matching/event/${eventId}`, {
        skills,
        lookingFor,
        experience,
        bio,
        preferredTrack
      });

      if (res.data?.success) {
        toast.success("Team-seeking profile published!");
        setMyRequest(res.data.teamRequest);
        setShowProfileForm(false);
        fetchData();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save profile.");
    } finally {
      setSaving(false);
    }
  };

  const handleWithdraw = async () => {
    if (!myRequest) return;
    try {
      const res = await api.put(`/matching/${myRequest._id}/withdraw`);
      if (res.data?.success) {
        toast.success("Team request withdrawn.");
        setMyRequest(null);
        fetchData();
      }
    } catch (err) {
      toast.error("Failed to withdraw.");
    }
  };

  const handleGetAiSuggestions = async () => {
    try {
      setSuggestionsLoading(true);
      setSuggestions(null);
      const res = await api.post(`/matching/event/${eventId}/ai-suggest`);
      if (res.data?.success) {
        setSuggestions(res.data);
        toast.success("AI teammate suggestions ready!");
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "AI matching failed.");
    } finally {
      setSuggestionsLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-slate-950">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-violet-500 border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white relative overflow-hidden py-12 px-4">
      <div className="absolute bottom-1/4 right-1/4 translate-x-1/2 translate-y-1/2 w-96 h-96 bg-violet-600/5 rounded-full blur-[120px] pointer-events-none" />

      <div className="max-w-6xl mx-auto space-y-8 relative z-10">

        {/* Back Link */}
        <Link
          to="/participant"
          className="flex items-center gap-1.5 text-slate-400 hover:text-white text-sm font-semibold transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Dashboard</span>
        </Link>

        {/* Title */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <div className="flex items-center gap-2 text-violet-400 text-xs font-bold uppercase tracking-wider">
              <Users className="h-4 w-4" />
              <span>SMART TEAM MATCHING ENGINE</span>
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight mt-1">Find Your Perfect Teammates</h1>
            <p className="text-slate-400 text-xs mt-1">AI-powered skill complementarity analysis to help you build the best hackathon team.</p>
          </div>

          {myRequest && myRequest.status === "seeking" ? (
            <div className="flex gap-2">
              <button
                onClick={handleGetAiSuggestions}
                disabled={suggestionsLoading}
                className="px-5 py-2.5 bg-gradient-to-r from-violet-600 to-emerald-500 hover:opacity-95 text-white font-bold rounded-xl text-xs uppercase tracking-wider disabled:opacity-50 flex items-center gap-1.5 shadow-md shadow-violet-600/10"
              >
                {suggestionsLoading ? (
                  <><RefreshCw className="h-4 w-4 animate-spin" /><span>Matching...</span></>
                ) : (
                  <><Sparkles className="h-4 w-4" /><span>Get AI Suggestions</span></>
                )}
              </button>
              <button
                onClick={() => setShowProfileForm(true)}
                className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 border border-white/10 rounded-xl text-xs font-bold uppercase"
              >
                Edit Profile
              </button>
              <button
                onClick={handleWithdraw}
                className="px-4 py-2.5 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 text-red-400 rounded-xl text-xs font-bold uppercase"
              >
                Withdraw
              </button>
            </div>
          ) : (
            <button
              onClick={() => setShowProfileForm(true)}
              className="px-5 py-2.5 bg-gradient-to-r from-violet-600 to-emerald-500 hover:opacity-95 text-white font-bold rounded-xl text-xs uppercase tracking-wider flex items-center gap-1.5 shadow-md shadow-violet-600/10"
            >
              <UserPlus className="h-4 w-4" />
              <span>Create Team-Seeking Profile</span>
            </button>
          )}
        </div>

        {/* Profile Form Modal */}
        {showProfileForm && (
          <div
            onClick={() => setShowProfileForm(false)}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-300"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-xl max-h-[85vh] overflow-y-auto glass-card p-6 sm:p-8 border border-white/10 bg-slate-900/95 space-y-6 animate-in zoom-in-95 duration-200"
            >
              <button
                onClick={() => setShowProfileForm(false)}
                className="absolute top-4 right-4 text-slate-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>

              <div>
                <h3 className="text-lg font-bold text-white">Team-Seeking Profile</h3>
                <p className="text-xs text-slate-400 mt-1">Share your skills and what you're looking for in teammates.</p>
              </div>

              <form onSubmit={handleSaveProfile} className="space-y-5">
                {/* Skills */}
                <div className="space-y-2">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Your Skills *</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={skillInput}
                      onChange={(e) => setSkillInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddSkill(skillInput, "skill"); }}}
                      placeholder="e.g. React, Python..."
                      className="flex-1 bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-violet-500"
                    />
                    <button type="button" onClick={() => handleAddSkill(skillInput, "skill")} className="px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs font-bold">Add</button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {skills.map(s => (
                      <span key={s} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-500/20 text-[10px] text-violet-300 font-bold">
                        {s}
                        <button type="button" onClick={() => handleRemoveTag(s, "skill")} className="hover:text-red-400"><X className="h-3 w-3" /></button>
                      </span>
                    ))}
                  </div>
                  {/* Quick suggestions */}
                  <div className="flex flex-wrap gap-1">
                    {SKILL_SUGGESTIONS.filter(s => !skills.includes(s)).slice(0, 10).map(s => (
                      <button key={s} type="button" onClick={() => handleAddSkill(s, "skill")}
                        className="px-2 py-0.5 bg-white/5 border border-white/5 rounded text-[9px] text-slate-500 hover:text-white hover:border-violet-500/30 transition-colors">
                        + {s}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Looking For */}
                <div className="space-y-2">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Skills You're Looking For</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={lookingInput}
                      onChange={(e) => setLookingInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddSkill(lookingInput, "looking"); }}}
                      placeholder="e.g. UI/UX Design, ML..."
                      className="flex-1 bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                    <button type="button" onClick={() => handleAddSkill(lookingInput, "looking")} className="px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs font-bold">Add</button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {lookingFor.map(s => (
                      <span key={s} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[10px] text-emerald-300 font-bold">
                        {s}
                        <button type="button" onClick={() => handleRemoveTag(s, "looking")} className="hover:text-red-400"><X className="h-3 w-3" /></button>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Experience + Track */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Experience Level</label>
                    <select value={experience} onChange={(e) => setExperience(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none">
                      <option value="beginner">Beginner</option>
                      <option value="intermediate">Intermediate</option>
                      <option value="advanced">Advanced</option>
                      <option value="expert">Expert</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Preferred Track</label>
                    <input type="text" value={preferredTrack} onChange={(e) => setPreferredTrack(e.target.value)}
                      placeholder="e.g. AI/ML Track"
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none" />
                  </div>
                </div>

                {/* Bio */}
                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Short Bio / Pitch</label>
                  <textarea rows={3} value={bio} onChange={(e) => setBio(e.target.value)}
                    placeholder="Tell potential teammates about yourself, your project ideas, and what you bring to the table..."
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-2.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-violet-500" />
                </div>

                <button type="submit" disabled={saving}
                  className="w-full py-3 bg-gradient-to-r from-violet-600 to-emerald-500 hover:opacity-95 text-white font-bold rounded-xl text-xs uppercase tracking-wider disabled:opacity-50">
                  {saving ? "Saving..." : "Publish Team-Seeking Profile"}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* AI Suggestions Panel */}
        {suggestions && (
          <div className="glass-card p-6 border border-violet-500/20 bg-violet-950/10 space-y-4 animate-in slide-in-from-top duration-300">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-violet-400" />
              <h3 className="font-bold text-sm text-slate-200">AI Teammate Recommendations</h3>
            </div>

            {suggestions.overallAdvice && (
              <p className="text-xs text-slate-400 italic bg-slate-950/40 p-3 border border-white/5 rounded-xl">
                "{suggestions.overallAdvice}"
              </p>
            )}

            {suggestions.suggestions.length === 0 ? (
              <p className="text-xs text-slate-500 italic text-center py-4">No compatible candidates found at this time.</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {suggestions.suggestions.map((match, idx) => (
                  <div key={match.id} className="bg-slate-950/40 border border-white/5 rounded-2xl p-5 space-y-3 hover:border-violet-500/20 transition-colors">
                    <div className="flex justify-between items-start">
                      <div>
                        <h4 className="font-bold text-sm text-white">{match.participant?.name || "Anonymous"}</h4>
                        <p className="text-[10px] text-slate-500">{match.participant?.email || ""}</p>
                      </div>
                      <div className="flex items-center gap-1 bg-violet-500/10 border border-violet-500/20 px-2 py-1 rounded-full">
                        <Star className="h-3 w-3 text-amber-400 fill-amber-400" />
                        <span className="text-xs font-bold font-mono text-violet-300">{match.compatibilityScore}%</span>
                      </div>
                    </div>

                    <p className="text-xs text-slate-400 leading-relaxed">{match.reason}</p>

                    <div className="flex flex-wrap gap-1">
                      {match.skills.map(s => (
                        <span key={s} className="px-2 py-0.5 bg-violet-500/5 border border-violet-500/10 rounded text-[9px] text-violet-300">{s}</span>
                      ))}
                    </div>

                    {match.bio && (
                      <p className="text-[10px] text-slate-500 italic border-t border-white/5 pt-2">"{match.bio}"</p>
                    )}

                    <div className="flex items-center justify-between text-[9px] text-slate-600">
                      <span className="uppercase tracking-wider font-bold">{match.experience}</span>
                      {match.preferredTrack && <span>Track: {match.preferredTrack}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Load Errors */}
        {(requestError || seekersError) && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-200"
          >
            <div className="space-y-1">
              {requestError && <p>{requestError}</p>}
              {seekersError && <p>{seekersError}</p>}
            </div>
            <button
              type="button"
              onClick={() => fetchData()}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-red-400/30 bg-red-500/20 px-3 py-1.5 font-bold uppercase tracking-wider text-red-100 hover:bg-red-500/30"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        )}

        {/* All Seekers Directory */}
        <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <input aria-label="Filter by skill" placeholder="Skill" value={filters.skill}
              onChange={(e) => setFilters((current) => ({ ...current, skill: e.target.value }))}
              className="bg-slate-950 border border-white/10 rounded-lg px-3 py-2 text-xs" />
            <input aria-label="Filter by looking-for tag" placeholder="Looking for" value={filters.lookingFor}
              onChange={(e) => setFilters((current) => ({ ...current, lookingFor: e.target.value }))}
              className="bg-slate-950 border border-white/10 rounded-lg px-3 py-2 text-xs" />
            <select aria-label="Filter by experience" value={filters.experience}
              onChange={(e) => setFilters((current) => ({ ...current, experience: e.target.value }))}
              className="bg-slate-950 border border-white/10 rounded-lg px-3 py-2 text-xs">
              <option value="">Any experience</option><option value="beginner">Beginner</option>
              <option value="intermediate">Intermediate</option><option value="advanced">Advanced</option><option value="expert">Expert</option>
            </select>
            <input aria-label="Filter by preferred track" placeholder="Preferred track" value={filters.preferredTrack}
              onChange={(e) => setFilters((current) => ({ ...current, preferredTrack: e.target.value }))}
              className="bg-slate-950 border border-white/10 rounded-lg px-3 py-2 text-xs" />
          </div>
          <div className="flex justify-between items-center">
            <h3 className="font-bold text-sm text-slate-200">Active Team Seekers ({pagination?.total ?? seekers.length})</h3>
            <button onClick={() => fetchData()} className="p-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-slate-400 hover:text-white">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>

          {seekersError && seekers.length === 0 ? (
            <div className="text-center py-12 border border-dashed border-red-500/20 rounded-2xl">
              <p className="text-xs text-red-300">Unable to load active team seekers for this event.</p>
            </div>
          ) : seekers.length === 0 ? (
            <div className="text-center py-12 border border-dashed border-white/10 rounded-2xl">
              <Users className="h-10 w-10 text-slate-700 mx-auto mb-3" />
              <p className="text-xs text-slate-500">{Object.values(filters).some(Boolean) ? "No seekers match these filters." : "No participants are currently seeking teammates for this event."}</p>
              <p className="text-[10px] text-slate-600 mt-1">Be the first to create a team-seeking profile!</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {seekers.map(seeker => (
                <div key={seeker._id} className="bg-slate-950/40 border border-white/5 rounded-2xl p-5 space-y-3 hover:border-white/10 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="h-9 w-9 rounded-full bg-gradient-to-br from-violet-600 to-emerald-500 flex items-center justify-center text-white font-bold text-xs shrink-0">
                      {seeker.participant?.name?.charAt(0)?.toUpperCase() || "?"}
                    </div>
                    <div className="min-w-0">
                      <h4 className="font-bold text-xs text-white truncate">{seeker.participant?.name || "Anonymous"}</h4>
                      <p className="text-[10px] text-slate-500 truncate">{seeker.participant?.email || ""}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1">
                    <span className="text-[8px] font-bold uppercase tracking-wider text-slate-600 mr-1 self-center">HAS:</span>
                    {seeker.skills.slice(0, 4).map(s => (
                      <span key={s} className="px-1.5 py-0.5 bg-violet-500/5 border border-violet-500/10 rounded text-[9px] text-violet-300">{s}</span>
                    ))}
                    {seeker.skills.length > 4 && <span className="text-[9px] text-slate-600">+{seeker.skills.length - 4}</span>}
                  </div>

                  {seeker.lookingFor.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      <span className="text-[8px] font-bold uppercase tracking-wider text-slate-600 mr-1 self-center">NEEDS:</span>
                      {seeker.lookingFor.slice(0, 3).map(s => (
                        <span key={s} className="px-1.5 py-0.5 bg-emerald-500/5 border border-emerald-500/10 rounded text-[9px] text-emerald-300">{s}</span>
                      ))}
                    </div>
                  )}

                  {seeker.bio && (
                    <p className="text-[10px] text-slate-500 italic line-clamp-2 border-t border-white/5 pt-2">"{seeker.bio}"</p>
                  )}

                  <div className="flex items-center justify-between text-[9px] text-slate-600">
                    <span className="capitalize font-bold">{seeker.experience}</span>
                    {seeker.preferredTrack && <span className="truncate max-w-[120px]">{seeker.preferredTrack}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
          {seekers.length > 0 && pagination?.hasMore && (
            <div className="text-center pt-2">
              <button type="button" onClick={handleLoadMore} disabled={moreLoading}
                className="px-5 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs font-bold disabled:opacity-50">
                {moreLoading ? "Loading..." : "Load more seekers"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default TeamMatching;
