import React, { useState, useEffect, useContext } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AuthContext } from "../context/AuthContext";
import api from "../services/api";
import { toast } from "react-hot-toast";
import {
  Zap, LogOut, ShieldCheck, Mail, Phone, User as UserIcon,
  Globe, FileText, Calendar, Upload, Trash2, Trophy, X,
  Search, Filter, ExternalLink, CheckCircle, Clock, Users, Shield,
  Award, Sparkles, ArrowRight, ChevronRight, BookOpen, Star, AlertCircle,
  BarChart2, CheckCircle2, MessageSquare, PlusCircle
} from "lucide-react";
import Navbar from "../components/layout/Navbar";
import RecommendedEvents from "../components/features/RecommendedEvents";
import StatusBadge from "../components/ui/StatusBadge";
import {
  SUBMISSIONS_PAGE_SIZE,
  mergePaginatedSubmissions,
  extractSubmissionsPagination,
} from "../utils/submissionPagination";

const BADGES = [
  { id: "pioneer", name: "Early Pioneer", description: "Joined EventBuddy OS beta cohort", icon: "🚀", earned: true },
  { id: "first_sub", name: "Project Builder", description: "Submitted first hackathon deliverable", icon: "⚡", earned: true },
  { id: "team_lead", name: "Team Leader", description: "Formed a team and invited collaborators", icon: "👑", earned: true },
  { id: "ai_screened", name: "Neural Verified", description: "Earned AI screening score > 80", icon: "🤖", earned: false },
  { id: "finalist", name: "Hackathon Finalist", description: "Shortlisted into top candidate pool", icon: "🏆", earned: false },
];

const ParticipantDashboard = () => {
  const { user, logout } = useContext(AuthContext);
  const navigate = useNavigate();

  // States
  const [registrations, setRegistrations] = useState([]);
  const [regPage, setRegPage] = useState(1);
  const [regTotalCount, setRegTotalCount] = useState(0);
  const [regHasMore, setRegHasMore] = useState(false);
  const [isLoadingMoreRegs, setIsLoadingMoreRegs] = useState(false);
  const [submissions, setSubmissions] = useState([]);
  const [subPage, setSubPage] = useState(1);
  const [subTotalCount, setSubTotalCount] = useState(0);
  const [subHasMore, setSubHasMore] = useState(false);
  const [isLoadingMoreSubs, setIsLoadingMoreSubs] = useState(false);
  const [publicEvents, setPublicEvents] = useState([]);
  const [announcements, setAnnouncements] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState("overview"); // "overview" | "registrations" | "submissions" | "teams"
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmingOffer, setConfirmingOffer] = useState(null);

  useEffect(() => {
    fetchAll();
  }, []);

  const fetchAll = async () => {
    setIsLoading(true);
    try {
      const [regRes, subRes, evtRes] = await Promise.allSettled([
        api.get("/registrations/my-registrations", { params: { page: 1, limit: 10 } }),
        api.get("/submissions/my-submissions", { params: { page: 1, limit: SUBMISSIONS_PAGE_SIZE } }),
        api.get("/events"),
      ]);

      if (regRes.status === "fulfilled" && regRes.value.data.success) {
        const regData = regRes.value.data;
        const items = regData.registrations || [];
        setRegistrations(items);
        setRegPage(regData.currentPage || 1);
        setRegTotalCount(regData.totalCount ?? items.length);
        setRegHasMore(Boolean(regData.hasMore));
      }
      if (subRes.status === "fulfilled" && subRes.value.data.success) {
        const subMeta = extractSubmissionsPagination(subRes.value.data, 1);
        setSubmissions(subMeta.items);
        setSubPage(subMeta.currentPage);
        setSubTotalCount(subMeta.totalCount);
        setSubHasMore(subMeta.hasMore);
      }
      if (evtRes.status === "fulfilled" && evtRes.value.data.success) {
        setPublicEvents(evtRes.value.data.events || []);
      }
    } catch (err) {
      toast.error("Failed to load participant dashboard data.");
    } finally {
      setIsLoading(false);
    }
  };

  const confirmOffer = async (eventId) => {
    if (confirmingOffer) return;
    setConfirmingOffer(eventId);
    try {
      const { data } = await api.get(`/registrations/event/${eventId}/promotion-offer`);
      if (!data.success || !data.token) throw new Error("Offer unavailable");
      const result = await api.post(`/registrations/event/${eventId}/confirm-promotion`, { token: data.token });
      if (!result.data.success) throw new Error("Confirmation failed");
      toast.success("Your reserved seat is confirmed.");
    } catch (err) {
      toast.error(err.response?.data?.message || "Unable to confirm offer. Please refresh and try again.");
    } finally {
      await fetchAll();
      setConfirmingOffer(null);
    }
  };

  const handleLogout = () => {
    logout();
    toast.success("Successfully logged out.");
    navigate("/login");
  };

  const handleCancelRegistration = async (eventId) => {
    if (!window.confirm("Cancel your registration for this event?")) return;
    try {
      const res = await api.delete(`/registrations/event/${eventId}`);
      if (res.data?.success) {
        toast.success(res.data.message);
        setRegistrations((prev) => prev.filter((r) => r.event?._id !== eventId));
        setRegTotalCount((prev) => Math.max(0, prev - 1));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to cancel registration.");
    }
  };

  const handleLoadMoreRegistrations = async () => {
    if (isLoadingMoreRegs || !regHasMore) return;
    setIsLoadingMoreRegs(true);
    try {
      const nextPage = regPage + 1;
      const res = await api.get("/registrations/my-registrations", {
        params: { page: nextPage, limit: 10 },
      });
      if (res.data?.success) {
        const incoming = res.data.registrations || [];
        setRegistrations((prev) => {
          const seen = new Set(prev.map((r) => r._id));
          return [...prev, ...incoming.filter((r) => !seen.has(r._id))];
        });
        setRegPage(res.data.currentPage || nextPage);
        setRegTotalCount(res.data.totalCount ?? registrations.length + incoming.length);
        setRegHasMore(Boolean(res.data.hasMore));
      }
    } catch (err) {
      toast.error("Failed to load more registrations.");
    } finally {
      setIsLoadingMoreRegs(false);
    }
  };

  const handleLoadMoreSubmissions = async () => {
    if (isLoadingMoreSubs || !subHasMore) return;
    setIsLoadingMoreSubs(true);
    try {
      const nextPage = subPage + 1;
      const res = await api.get("/submissions/my-submissions", {
        params: { page: nextPage, limit: SUBMISSIONS_PAGE_SIZE },
      });
      if (res.data?.success) {
        const subMeta = extractSubmissionsPagination(
          res.data,
          nextPage,
          submissions.length + (res.data.submissions?.length || 0)
        );
        setSubmissions((prev) => mergePaginatedSubmissions(prev, subMeta.items));
        setSubPage(subMeta.currentPage);
        setSubTotalCount(subMeta.totalCount);
        setSubHasMore(subMeta.hasMore);
      }
    } catch (err) {
      toast.error("Failed to load more submissions.");
    } finally {
      setIsLoadingMoreSubs(false);
    }
  };

  const handleDeleteSubmission = async (submissionId) => {
    if (!window.confirm("Delete this submission? The uploaded deliverable will be permanently removed.")) return;
    try {
      const res = await api.delete(`/submissions/${submissionId}`);
      if (res.data?.success) {
        toast.success(res.data.message);
        setSubmissions((prev) => prev.filter((s) => s._id !== submissionId));
        setSubTotalCount((prev) => Math.max(0, prev - 1));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Deletion failed.");
    }
  };

  const formatDate = (d) => {
    if (!d) return "TBD";
    return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  // Completion calculation
  const completionPercentage = user?.profileCompletionPercentage || 65;
  const confirmedRegs = registrations.filter(r => r.status === "registered");
  const pendingRegs = registrations.filter(r => r.status === "pending");
  const myTeams = registrations.filter(r => r.registrationType === "team");
  const latestSubmission = submissions[0] || null;

  return (
    <div className="min-h-screen bg-dashboard text-slate-100 relative overflow-x-hidden selection:bg-secondary/30">
      {/* Background glow overlays */}
      <div className="absolute top-0 left-1/4 -translate-x-1/2 w-[600px] h-[600px] bg-secondary/10 rounded-full blur-[150px] pointer-events-none" />
      <div className="absolute top-1/3 right-0 w-[500px] h-[500px] bg-primary/10 rounded-full blur-[150px] pointer-events-none" />

      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-24 pb-16 relative z-10">
        
        {registrations.filter(r => r.status === "offered" && r.event?._id).map(r => (
          <section key={r._id} className="glass-card border border-amber-400/40 rounded-xl p-4 mb-4" aria-label="Waitlist promotion offer">
            <h2 className="font-bold text-amber-300">Reserved seat offer: {r.event.title || r.event.name || "Event"}</h2>
            <p className="text-sm text-slate-200">Confirm your reservation before {r.promotionExpiresAt ? new Date(r.promotionExpiresAt).toLocaleString() : "the offer expires"}.</p>
            <button type="button" disabled={confirmingOffer !== null || (r.promotionExpiresAt && new Date(r.promotionExpiresAt).getTime() <= Date.now())}
              onClick={() => confirmOffer(r.event._id)}
              className="mt-3 rounded-lg bg-secondary px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">
              {confirmingOffer === r.event._id ? "Confirming…" : "Confirm reserved seat"}
            </button>
          </section>
        ))}
        {/* 3-Column Command Center Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          
          {/* ==================================================== */}
          {/* LEFT SIDEBAR (Col span 3) */}
          {/* ==================================================== */}
          <div className="lg:col-span-3 space-y-6">
            
            {/* Profile Avatar Card with Completion Ring */}
            <div className="glass-card border border-white/10 p-6 rounded-2xl relative overflow-hidden text-center space-y-4">
              <div className="relative inline-block mx-auto">
                <div className="w-20 h-20 rounded-2xl overflow-hidden bg-slate-800 border-2 border-secondary shadow-lg shadow-secondary/20 flex items-center justify-center mx-auto">
                  {user?.avatar ? (
                    <img src={user.avatar} alt={user.name} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-2xl font-black text-secondary">
                      {user?.name?.slice(0, 2).toUpperCase() || "H"}
                    </span>
                  )}
                </div>

                {/* Circular Percentage Pill */}
                <div className="absolute -bottom-2 -right-2 bg-slate-900 border border-secondary px-2 py-0.5 rounded-full text-[10px] font-black text-secondary font-mono">
                  {completionPercentage}%
                </div>
              </div>

              <div>
                <h2 className="text-base font-extrabold text-white truncate">{user?.name}</h2>
                <p className="text-xs text-slate-400 font-mono truncate">{user?.email}</p>
                {user?.college && (
                  <p className="text-[11px] text-slate-400 mt-1 flex items-center justify-center gap-1">
                    <BookOpen className="h-3 w-3 text-secondary shrink-0" />
                    <span className="truncate max-w-[180px]">{user.college}</span>
                  </p>
                )}
                <div className="flex items-center justify-center gap-1 mt-2">
                  <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-secondary/15 text-secondary border border-secondary/30">
                    Participant
                  </span>
                  {user?.isVerified && (
                    <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                      <ShieldCheck className="h-3 w-3" /> Verified
                    </span>
                  )}
                </div>
              </div>

              {/* Quick Stats Grid */}
              <div className="grid grid-cols-3 gap-2 pt-3 border-t border-white/5 text-center">
                <div className="p-2 rounded-xl bg-white/[0.02] border border-white/5">
                  <div className="text-base font-black text-white">{confirmedRegs.length}</div>
                  <div className="text-[9px] uppercase font-bold text-slate-500">Joined</div>
                </div>
                <div className="p-2 rounded-xl bg-white/[0.02] border border-white/5">
                  <div className="text-base font-black text-secondary">{subTotalCount || submissions.length}</div>
                  <div className="text-[9px] uppercase font-bold text-slate-500">Submits</div>
                </div>
                <div className="p-2 rounded-xl bg-white/[0.02] border border-white/5">
                  <div className="text-base font-black text-amber-400">
                    {submissions.filter(s => s.status === "winner" || s.shortlistStatus === "shortlisted").length}
                  </div>
                  <div className="text-[9px] uppercase font-bold text-slate-500">Wins/Lists</div>
                </div>
              </div>

              {/* Nav Quick Links */}
              <div className="space-y-1.5 pt-2 border-t border-white/5 text-left text-xs font-semibold">
                <button
                  onClick={() => setActiveTab("overview")}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl transition-all ${
                    activeTab === "overview" ? "bg-secondary/15 text-secondary font-bold" : "text-slate-400 hover:text-white hover:bg-white/5"
                  }`}
                >
                  <span className="flex items-center gap-2"><Zap className="h-4 w-4" /> Command Center</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setActiveTab("registrations")}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl transition-all ${
                    activeTab === "registrations" ? "bg-secondary/15 text-secondary font-bold" : "text-slate-400 hover:text-white hover:bg-white/5"
                  }`}
                >
                  <span className="flex items-center gap-2"><Calendar className="h-4 w-4" /> My Events ({confirmedRegs.length})</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setActiveTab("submissions")}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl transition-all ${
                    activeTab === "submissions" ? "bg-secondary/15 text-secondary font-bold" : "text-slate-400 hover:text-white hover:bg-white/5"
                  }`}
                >
                  <span className="flex items-center gap-2"><FileText className="h-4 w-4" /> Submissions ({submissions.length})</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setActiveTab("teams")}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl transition-all ${
                    activeTab === "teams" ? "bg-secondary/15 text-secondary font-bold" : "text-slate-400 hover:text-white hover:bg-white/5"
                  }`}
                >
                  <span className="flex items-center gap-2"><Users className="h-4 w-4" /> My Teams ({myTeams.length})</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <Link
                  to="/profile"
                  className="flex items-center justify-between px-3 py-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/5 transition-all"
                >
                  <span className="flex items-center gap-2"><UserIcon className="h-4 w-4" /> Edit Profile</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>

            {/* Achievement Badges Showcase */}
            <div className="glass-card border border-white/10 p-5 rounded-2xl space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Award className="h-4 w-4 text-amber-400" />
                  <span>Badges Earned</span>
                </h3>
                <span className="text-[10px] text-slate-500 font-mono">
                  {BADGES.filter(b => b.earned).length}/{BADGES.length}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {BADGES.map((b) => (
                  <div
                    key={b.id}
                    className={`p-2.5 rounded-xl border flex flex-col items-center text-center gap-1 transition-all ${
                      b.earned
                        ? "bg-slate-900/60 border-amber-500/30 text-white"
                        : "bg-slate-950/40 border-white/5 text-slate-600 opacity-60"
                    }`}
                    title={b.description}
                  >
                    <span className="text-xl">{b.icon}</span>
                    <span className="text-[10px] font-bold truncate max-w-full">{b.name}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* ==================================================== */}
          {/* MAIN CONTENT AREA (Col span 6) */}
          {/* ==================================================== */}
          <div className="lg:col-span-6 space-y-6">
            
            {/* Personalized Greeting Banner */}
            <div className="glass-card border border-secondary/30 rounded-2xl p-6 sm:p-8 bg-gradient-to-r from-secondary/15 via-slate-900/90 to-primary/15 relative overflow-hidden">
              <div className="relative z-10 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-extrabold uppercase tracking-widest px-2.5 py-1 rounded-md bg-secondary/20 text-secondary border border-secondary/30 flex items-center gap-1">
                    <Sparkles className="h-3 w-3" /> Live Operating System
                  </span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
                  Welcome Back, <span className="text-secondary">{user?.name?.split(" ")[0]}</span> 👋
                </h1>
                <p className="text-xs text-slate-300 max-w-md leading-relaxed">
                  You have <strong className="text-white">{confirmedRegs.length}</strong> active hackathons and <strong className="text-white">{submissions.length}</strong> project deliverables submitted.
                </p>
                <div className="flex flex-wrap gap-2 pt-2">
                  <Link
                    to="/events"
                    className="btn-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-primary/20"
                  >
                    <Search className="h-3.5 w-3.5" />
                    <span>Explore New Challenges</span>
                  </Link>
                  <Link
                    to="/profile"
                    className="px-4 py-2 rounded-xl bg-white/[0.04] border border-white/10 hover:bg-white/10 text-xs font-bold text-slate-300 hover:text-white transition-all flex items-center gap-1.5"
                  >
                    <span>Complete Profile</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            </div>

            {/* AI Screening Scorecard Summary (If submissions exist) */}
            {latestSubmission && latestSubmission.aiScore !== null && (
              <div className="glass-card border border-primary/30 p-5 rounded-2xl bg-gradient-to-br from-primary/10 to-slate-900/80 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl bg-primary/20 text-primary flex items-center justify-center font-bold">
                      ⚡
                    </div>
                    <div>
                      <h3 className="text-xs font-bold text-white">Latest AI Screening Scorecard</h3>
                      <p className="text-[10px] text-slate-400 font-mono truncate max-w-[220px]">{latestSubmission.projectTitle}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-xl font-black text-primary font-mono">{latestSubmission.aiScore}</span>
                    <span className="text-[10px] text-slate-500 font-mono">/100</span>
                  </div>
                </div>

                {latestSubmission.aiAnalysis && (
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/5 text-center">
                    <div className="p-2 rounded-lg bg-slate-900/60 border border-white/5">
                      <div className="text-xs font-bold text-emerald-400">
                        {latestSubmission.aiAnalysis.technicalScore || "8"}/10
                      </div>
                      <div className="text-[9px] uppercase font-bold text-slate-500">Technical</div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/60 border border-white/5">
                      <div className="text-xs font-bold text-blue-400">
                        {latestSubmission.aiAnalysis.designScore || "8"}/10
                      </div>
                      <div className="text-[9px] uppercase font-bold text-slate-500">Design</div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/60 border border-white/5">
                      <div className="text-xs font-bold text-violet-400">
                        {latestSubmission.aiAnalysis.viabilityScore || "8"}/10
                      </div>
                      <div className="text-[9px] uppercase font-bold text-slate-500">Viability</div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB: OVERVIEW or MY EVENTS */}
            {activeTab === "overview" || activeTab === "registrations" ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-secondary" />
                    <span>Enrolled Events & Deadlines</span>
                  </h3>
                  <Link to="/events" className="text-xs text-secondary hover:underline font-bold">Browse all &rarr;</Link>
                </div>

                {isLoading ? (
                  <div className="flex justify-center py-12">
                    <div className="h-6 w-6 animate-spin rounded-full border-2 border-secondary border-t-transparent" />
                  </div>
                ) : confirmedRegs.length === 0 ? (
                  <div className="border border-dashed border-white/10 rounded-2xl p-8 text-center bg-white/[0.01]">
                    <Calendar className="h-10 w-10 text-slate-600 mx-auto mb-3" />
                    <p className="text-xs font-bold text-slate-400">No active event registrations yet.</p>
                    <p className="text-[11px] text-slate-500 mt-1">Explore trending hackathons and register solo or as a team.</p>
                    <Link to="/events" className="btn-primary mt-4 px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5">
                      <Search className="h-3.5 w-3.5" /> Find Hackathons
                    </Link>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {confirmedRegs.map((reg) => {
                      const ev = reg.event;
                      if (!ev) return null;
                      const hasSubmission = submissions.some((s) => s.event?._id === ev._id);

                      return (
                        <div key={reg._id} className="glass-card border border-white/10 p-5 rounded-2xl hover:border-white/20 transition-all space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <div className="flex items-center gap-2 mb-1">
                                <span className="text-[9px] font-bold uppercase tracking-wider bg-white/5 border border-white/10 px-2 py-0.5 rounded text-slate-400">
                                  {ev.category}
                                </span>
                                <span className="text-[9px] font-bold uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded">
                                  Confirmed
                                </span>
                              </div>
                              <Link to={`/events/${ev._id}`} className="text-sm font-bold text-white hover:text-secondary transition-colors">
                                {ev.title}
                              </Link>
                              <div className="flex items-center gap-3 mt-1.5 text-xs text-slate-500 font-mono">
                                <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {formatDate(ev.eventStart)}</span>
                                {ev.submissionDeadline && (
                                  <span className="flex items-center gap-1 text-amber-400"><AlertCircle className="h-3 w-3" /> Due {formatDate(ev.submissionDeadline)}</span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {hasSubmission ? (
                                <span className="text-[10px] font-bold uppercase bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 px-2.5 py-1 rounded-lg flex items-center gap-1">
                                  <CheckCircle className="h-3 w-3" /> Submitted
                                </span>
                              ) : (
                                <Link
                                  to={`/participant/events/${ev._id}/submit`}
                                  className="px-3 py-1.5 rounded-lg bg-secondary text-white text-xs font-bold hover:bg-secondary/90 transition-all flex items-center gap-1 shadow-md shadow-secondary/20"
                                >
                                  <Upload className="h-3 w-3" /> Submit
                                </Link>
                              )}
                              <Link
                                to={`/events/${ev._id}`}
                                className="p-1.5 bg-slate-900 border border-white/10 hover:border-white/30 rounded-lg text-slate-400 hover:text-white"
                                title="View Event"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </Link>
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    {(regHasMore || regTotalCount > registrations.length) && (
                      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                        <span className="text-xs text-slate-400">
                          Showing {registrations.length} of {regTotalCount} registrations
                        </span>
                        {regHasMore && (
                          <button
                            type="button"
                            onClick={handleLoadMoreRegistrations}
                            disabled={isLoadingMoreRegs}
                            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white transition-all disabled:opacity-50"
                          >
                            {isLoadingMoreRegs ? "Loading..." : "Load More Registrations"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Recommended Events Section */}
                <div className="pt-4">
                  <RecommendedEvents />
                </div>
              </div>
            ) : null}

            {/* TAB: SUBMISSIONS */}
            {activeTab === "submissions" && (
              <div className="space-y-4">
                <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                  <FileText className="h-4 w-4 text-primary" />
                  <span>My Project Deliverables ({subTotalCount || submissions.length})</span>
                </h3>

                {submissions.length === 0 ? (
                  <div className="border border-dashed border-white/10 rounded-2xl p-8 text-center bg-white/[0.01]">
                    <FileText className="h-10 w-10 text-slate-600 mx-auto mb-3" />
                    <p className="text-xs font-bold text-slate-400">No project submissions yet.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {submissions.map((sub) => (
                      <div key={sub._id} className="glass-card border border-white/10 p-5 rounded-2xl hover:border-white/20 transition-all space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <span className="text-[9px] font-bold uppercase tracking-wider bg-primary/10 text-primary border border-primary/20 px-2 py-0.5 rounded">
                              {sub.track?.name || "General Track"}
                            </span>
                            <h4 className="text-sm font-bold text-white mt-1">{sub.projectTitle}</h4>
                            <p className="text-xs text-slate-400 mt-1 line-clamp-2">{sub.projectDescription}</p>
                          </div>
                          <div className="text-right">
                            <span className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded-lg border ${
                              sub.status === "winner" ? "bg-amber-500/20 text-amber-400 border-amber-500/30" :
                              sub.status === "shortlisted" ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/30" :
                              sub.status === "screened" ? "bg-blue-500/20 text-blue-400 border-blue-500/30" :
                              "bg-slate-500/20 text-slate-400 border-slate-500/30"
                            }`}>
                              {sub.status}
                            </span>
                            {sub.aiScore !== null && (
                              <div className="text-xs font-black text-primary font-mono mt-1">Score: {sub.aiScore}/100</div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t border-white/5 text-xs text-slate-500 font-mono">
                          <span>Submitted: {formatDate(sub.submittedAt)}</span>
                          <button
                            onClick={() => handleDeleteSubmission(sub._id)}
                            className="text-red-400 hover:text-red-300 font-sans text-xs flex items-center gap-1"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Delete
                          </button>
                        </div>
                      </div>
                    ))}
                    {subTotalCount > submissions.length && (
                      <div className="flex items-center justify-between pt-2">
                        <span className="text-xs text-slate-400">
                          Showing {submissions.length} of {subTotalCount} submissions
                        </span>
                        {subHasMore && (
                          <button
                            type="button"
                            onClick={handleLoadMoreSubmissions}
                            disabled={isLoadingMoreSubs}
                            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white transition-all disabled:opacity-50"
                          >
                            {isLoadingMoreSubs ? "Loading..." : "Load More Submissions"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB: TEAMS */}
            {activeTab === "teams" && (
              <div className="space-y-4">
                <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                  <Users className="h-4 w-4 text-secondary" />
                  <span>My Teams ({myTeams.length})</span>
                </h3>

                {myTeams.length === 0 ? (
                  <div className="border border-dashed border-white/10 rounded-2xl p-8 text-center bg-white/[0.01]">
                    <Users className="h-10 w-10 text-slate-600 mx-auto mb-3" />
                    <p className="text-xs font-bold text-slate-400">You are not part of any team cohorts yet.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {myTeams.map((t) => (
                      <div key={t._id} className="glass-card border border-white/10 p-5 rounded-2xl space-y-3">
                        <div className="flex items-center justify-between">
                          <div>
                            <h4 className="text-sm font-bold text-white">{t.teamName}</h4>
                            <p className="text-xs text-slate-400">Event: {t.event?.title}</p>
                          </div>
                          <span className="text-[10px] font-bold text-secondary font-mono">
                            {t.teamMembers.length} Members
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-white/5 text-xs">
                          {t.teamMembers.map((m, idx) => (
                            <div key={idx} className="p-2 rounded-xl bg-slate-900/60 border border-white/5 flex items-center justify-between">
                              <span className="text-slate-300 font-semibold">{m.name}</span>
                              <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded ${
                                m.status === "accepted" ? "text-emerald-400" : "text-amber-400"
                              }`}>
                                {m.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                    {subTotalCount > submissions.length && (
                      <div className="flex items-center justify-between pt-2">
                        <span className="text-xs text-slate-400">
                          Showing {submissions.length} of {subTotalCount} submissions
                        </span>
                        {subHasMore && (
                          <button
                            type="button"
                            onClick={handleLoadMoreSubmissions}
                            disabled={isLoadingMoreSubs}
                            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white transition-all disabled:opacity-50"
                          >
                            {isLoadingMoreSubs ? "Loading..." : "Load More Submissions"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ==================================================== */}
          {/* RIGHT ACTIVITY PANEL (Col span 3) */}
          {/* ==================================================== */}
          <div className="lg:col-span-3 space-y-6">
            
            {/* Quick Actions Panel */}
            <div className="glass-card border border-white/10 p-5 rounded-2xl space-y-3">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400">Quick Actions</h3>
              <div className="space-y-2">
                <Link
                  to="/events"
                  className="w-full flex items-center justify-between p-3 rounded-xl bg-primary/10 border border-primary/20 text-white hover:bg-primary/20 transition-all text-xs font-bold group"
                >
                  <span className="flex items-center gap-2"><PlusCircle className="h-4 w-4 text-primary" /> Find Hackathons</span>
                  <ArrowRight className="h-3.5 w-3.5 group-hover:translate-x-1 transition-transform" />
                </Link>

                <Link
                  to="/profile"
                  className="w-full flex items-center justify-between p-3 rounded-xl bg-secondary/10 border border-secondary/20 text-white hover:bg-secondary/20 transition-all text-xs font-bold group"
                >
                  <span className="flex items-center gap-2"><UserIcon className="h-4 w-4 text-secondary" /> Update Skills & Bio</span>
                  <ArrowRight className="h-3.5 w-3.5 group-hover:translate-x-1 transition-transform" />
                </Link>
              </div>
            </div>

            {/* Live Announcements Highlight */}
            <div className="glass-card border border-white/10 p-5 rounded-2xl space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <MessageSquare className="h-4 w-4 text-primary" />
                  <span>Platform Highlights</span>
                </h3>
              </div>
              <div className="space-y-2 text-xs">
                <div className="p-3 rounded-xl bg-slate-900/60 border border-white/5 space-y-1">
                  <div className="font-bold text-white flex items-center gap-1.5">
                    <Sparkles className="h-3 w-3 text-secondary" />
                    <span>AI Screening Active</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    All project submissions are automatically reviewed with instant feedback on technical architecture and novelty.
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-slate-900/60 border border-white/5 space-y-1">
                  <div className="font-bold text-white flex items-center gap-1.5">
                    <Globe className="h-3 w-3 text-primary" />
                    <span>Smart Team Matching</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Find teammates with complementary skills for ongoing hackathon tracks.
                  </p>
                </div>
              </div>
            </div>

          </div>

        </div>

      </main>
    </div>
  );
};

export default ParticipantDashboard;
