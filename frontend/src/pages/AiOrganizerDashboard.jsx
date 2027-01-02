import React, { useState, useEffect, useContext } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import api from "../services/api";
import { AuthContext } from "../context/AuthContext";
import { toast } from "react-hot-toast";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend, LineChart, Line
} from "recharts";
import {
  Zap, ArrowLeft, Bot, Award, CheckCircle, XCircle, X, Clock, Search,
  Download, RefreshCw, Eye, Sparkles, Filter, ChevronRight, ShieldAlert,
  FileSpreadsheet, FileText, Settings
} from "lucide-react";
import Navbar from "../components/layout/Navbar";
import {
  getScreeningState,
  getScreeningCounts,
  isScreeningActive,
  isScreeningComplete,
} from "../utils/screeningStatus.js";
import { groupedAnalyticsSections, scoreRangeLabel } from "../utils/groupedAnalytics.js";

const COLORS = ["#8b5cf6", "#10b981", "#3b82f6", "#f59e0b", "#ec4899", "#64748b"];

const AiOrganizerDashboard = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);

  // States
  const [event, setEvent] = useState(null);
  const [submissions, setSubmissions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(false);
  const [analytics, setAnalytics] = useState(null);
  
  // Shortlisting State
  const [shortlistPrompt, setShortlistPrompt] = useState("");

  // Export handler — uses api interceptor so JWT header is always sent
  const handleExport = async (format) => {
    try {
      const mimeTypes = { csv: "text/csv", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pdf: "application/pdf" };
      const extensions = { csv: "csv", xlsx: "xlsx", pdf: "pdf" };
      const res = await api.get(`/submissions/event/${id}/export/${format}`, { responseType: "blob" });
      const url = URL.createObjectURL(new Blob([res.data], { type: mimeTypes[format] }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `submissions-${id}.${extensions[format]}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(`Export failed: ${err?.response?.data?.message || err.message}`);
    }
  };
  const [shortlisting, setShortlisting] = useState(false);
  const [shortlistResult, setShortlistResult] = useState(null);
  const [applyShortlistStatus, setApplyShortlistStatus] = useState(true);

  // Selected Submission Modal
  const [selectedSub, setSelectedSub] = useState(null);
  const [overrideScore, setOverrideScore] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [isOverriding, setIsOverriding] = useState(false);

  const handleAdvanceTop = async (topCount = 10) => {
    if (!window.confirm(`Are you sure you want to advance the top ${topCount} ranked candidates to the shortlist and send notification emails?`)) return;
    try {
      const res = await api.post(`/submissions/event/${id}/advance-top`, { topN: topCount, notifyEmail: true });
      if (res.data?.success) {
        toast.success(res.data.message);
        fetchData(false);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to advance top candidates.");
    }
  };

  const handleJudgeOverride = async (e) => {
    e.preventDefault();
    if (!selectedSub || overrideScore === "") return;

    setIsOverriding(true);
    try {
      const res = await api.post(`/submissions/${selectedSub._id}/override`, {
        finalScore: Number(overrideScore),
        reason: overrideReason || "Organizer manual score override",
      });

      if (res.data?.success) {
        toast.success("Score override recorded with audit log!");
        setSelectedSub(res.data.submission);
        fetchData(false);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save override.");
    } finally {
      setIsOverriding(false);
    }
  };

  const fetchData = async (showLoading = true) => {
    try {
      if (showLoading) setLoading(true);
      
      const eventRes = await api.get(`/events/${id}`);
      if (eventRes.data && eventRes.data.success) {
        setEvent(eventRes.data.event);
      }

      const subsRes = await api.get(`/submissions/event/${id}`);
      if (subsRes.data && subsRes.data.success) {
        setSubmissions(subsRes.data.submissions);
      }

      const analyticsRes = await api.get(`/submissions/event/${id}/analytics`);
      if (analyticsRes.data && analyticsRes.data.success) {
        setAnalytics(analyticsRes.data.analytics);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to load dashboard data.");
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [id]);

  // Keep polling for both queued and actively processing screenings.
  const activeScreenings = submissions.filter(isScreeningActive);
  const failedScreenings = submissions.filter(
    (submission) => getScreeningState(submission) === "failed"
  );
  const hasActiveScreening = activeScreenings.length > 0;

  useEffect(() => {
    setPolling(hasActiveScreening);
    if (!hasActiveScreening) return undefined;

    const interval = setInterval(() => {
      fetchData(false);
    }, 5000);

    // Always stop polling when the event changes or the dashboard unmounts.
    return () => clearInterval(interval);
  }, [hasActiveScreening, id]);

  const handleReScreen = async (subId) => {
    try {
      const res = await api.post(`/submissions/${subId}/re-screen`);
      if (res.data && res.data.success) {
        toast.success("AI screening queued! Analysis started in the background.");
        // Instantly update status locally to show spinner
        setSubmissions(prev => prev.map(sub => sub._id === subId ? { ...sub, status: "screening_pending", screeningStatus: "queued" } : sub));
      }
    } catch (err) {
      toast.error("Failed to re-screen project.");
    }
  };

  const handleBatchScreen = async () => {
    if (!window.confirm("Are you sure you want to trigger AI screening for all submissions? This will re-analyze all deliverables.")) {
      return;
    }
    try {
      const res = await api.post(`/submissions/event/${id}/batch-screen`);
      if (res.data && res.data.success) {
        toast.success(res.data.message || "Bulk AI screening queued successfully!");
        setSubmissions(prev => prev.map(sub => ({ ...sub, status: "screening_pending", screeningStatus: "queued" })));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to trigger bulk screening.");
    }
  };

  const handleUpdateStatus = async (subId, newStatus) => {
    try {
      const res = await api.put(`/submissions/${subId}/status`, { status: newStatus });
      if (res.data && res.data.success) {
        toast.success(`Submission status updated to ${newStatus}.`);
        fetchData(false);
        if (selectedSub && selectedSub._id === subId) {
          setSelectedSub(res.data.submission);
        }
      }
    } catch (err) {
      toast.error("Failed to update status.");
    }
  };

  const handleAiShortlistSubmit = async (e) => {
    e.preventDefault();
    if (!shortlistPrompt.trim()) return;

    try {
      setShortlisting(true);
      setShortlistResult(null);

      const res = await api.post(`/submissions/event/${id}/ai-shortlist`, {
        prompt: shortlistPrompt.trim(),
        updateStatus: applyShortlistStatus
      });

      if (res.data && res.data.success) {
        setShortlistResult(res.data);
        toast.success(`AI evaluated matches! Found ${res.data.matchedCount} project(s).`);
        fetchData(false); // reload to get new shortlist statuses
      }
    } catch (err) {
      toast.error("AI shortlisting request failed.");
    } finally {
      setShortlisting(false);
    }
  };

  // Calculations
  const totalCount = submissions.length;
  const screeningCounts = getScreeningCounts(submissions);
  const screenedCount = screeningCounts.completed;
  const activeCount = screeningCounts.active;
  const screenedPercent = totalCount > 0 ? Math.round((screenedCount / totalCount) * 100) : 0;
  const shortlistedCount = submissions.filter(s => s.shortlistStatus === "shortlisted").length;
  
  const screenedWithScores = submissions.filter(
    (submission) => isScreeningComplete(submission) && Number.isFinite(submission.aiScore)
  );
  const avgOverallScore = screenedWithScores.length > 0 
    ? (screenedWithScores.reduce((acc, curr) => acc + curr.aiScore, 0) / screenedWithScores.length).toFixed(1)
    : "N/A";

  const getDaysRemaining = () => {
    if (!event?.eventEnd) return "N/A";
    const diff = new Date(event.eventEnd) - new Date();
    const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
    return days > 0 ? days : 0;
  };

  // Recharts: Score Distribution
  const getScoreDistributionData = () => {
    const counts = { "0-20": 0, "21-40": 0, "41-60": 0, "61-80": 0, "81-100": 0 };
    screenedWithScores.forEach(sub => {
      const score = sub.aiScore;
      if (score <= 20) counts["0-20"]++;
      else if (score <= 40) counts["21-40"]++;
      else if (score <= 60) counts["41-60"]++;
      else if (score <= 80) counts["61-80"]++;
      else counts["81-100"]++;
    });
    return Object.keys(counts).map(range => ({ range, count: counts[range] }));
  };

  // Recharts: Domain Breakdown
  const getDomainBreakdownData = () => {
    const domains = {};
    screenedWithScores.forEach(sub => {
      const dom = sub.aiAnalysis?.domain || "Other";
      domains[dom] = (domains[dom] || 0) + 1;
    });
    return Object.keys(domains).map(name => ({ name, value: domains[name] }));
  };

  // Top 10 Ranked Submissions
  const sortedSubmissions = [...submissions]
    .filter(s => s.aiScore !== null)
    .sort((a, b) => b.aiScore - a.aiScore)
    .slice(0, 10);

  if (loading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-slate-950">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white relative overflow-hidden">
      {/* Background glow orb */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-emerald-500/5 rounded-full blur-[120px] pointer-events-none" />

      <Navbar />

      <div className="max-w-7xl mx-auto space-y-8 relative z-10 px-4 pt-24 pb-16">
        
        {/* Back Link */}
        <Link
          to={`/organizer`}
          className="flex items-center gap-1.5 text-slate-400 hover:text-white text-sm font-semibold transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Organizer Workspace</span>
        </Link>

        {/* Dashboard Title & Export */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold uppercase tracking-wider">
              <Bot className="h-4 w-4" />
              <span>AI ASSESSMENT LAYER</span>
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight mt-1">AI Intelligence OS: {event?.title}</h1>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => handleExport("csv")}
              className="px-3.5 py-2 bg-slate-900 border border-white/15 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-slate-800 transition-colors flex items-center gap-1.5"
            >
              <FileText className="h-4 w-4 text-emerald-400" />
              <span>Export CSV</span>
            </button>
            <button
              onClick={() => handleExport("xlsx")}
              className="px-3.5 py-2 bg-slate-900 border border-white/15 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-slate-800 transition-colors flex items-center gap-1.5"
            >
              <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
              <span>Export Excel</span>
            </button>
            <button
              onClick={() => handleExport("pdf")}
              className="px-3.5 py-2 bg-slate-900 border border-white/15 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-slate-800 transition-colors flex items-center gap-1.5"
            >
              <FileText className="h-4 w-4 text-violet-400" />
              <span>Shortlist PDF</span>
            </button>
            <button
              onClick={handleBatchScreen}
              className="px-3.5 py-2 bg-slate-900 border border-white/15 hover:border-violet-500/50 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-slate-800 transition-colors flex items-center gap-1.5 text-violet-400"
              title="Re-run AI analysis on all submissions for this event"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Batch Screen</span>
            </button>
          </div>
        </div>

        {/* Top Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="glass-card p-5 border border-white/5 bg-white/[0.01]">
            <p className="text-[10px] text-slate-500 uppercase tracking-wider font-bold">Total Submissions</p>
            <p className="text-2xl font-black mt-2 font-mono">{totalCount}</p>
          </div>
          <div className="glass-card p-5 border border-white/5 bg-white/[0.01] relative">
            <p className="text-[10px] text-slate-500 uppercase tracking-wider font-bold">AI Screened</p>
            <div className="flex items-baseline gap-1 mt-2">
              <span className="text-2xl font-black font-mono text-emerald-400">{screenedCount}</span>
              <span className="text-xs text-slate-500">/ {totalCount} ({screenedPercent}%)</span>
            </div>
            {polling && (
              <span className="absolute top-2 right-2 flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
            )}
          </div>
          <div className="glass-card p-5 border border-white/5 bg-white/[0.01]">
            <p className="text-[10px] text-slate-500 uppercase tracking-wider font-bold">Shortlisted</p>
            <p className="text-2xl font-black mt-2 font-mono text-violet-400">{shortlistedCount}</p>
          </div>
          <div className="glass-card p-5 border border-white/5 bg-white/[0.01]">
            <p className="text-[10px] text-slate-500 uppercase tracking-wider font-bold">Avg AI Score</p>
            <p className="text-2xl font-black mt-2 font-mono text-amber-400">{avgOverallScore}</p>
          </div>
          <div className="glass-card p-5 border border-white/5 bg-white/[0.01] col-span-2 md:col-span-1">
            <p className="text-[10px] text-slate-500 uppercase tracking-wider font-bold">Days Remaining</p>
            <p className="text-2xl font-black mt-2 font-mono text-white">{getDaysRemaining()}</p>
          </div>
        </div>

        {/* Dynamic Queue Warning */}
        {activeCount > 0 && (
          <div className="flex items-center gap-3 p-4 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-2xl text-xs sm:text-sm">
            <RefreshCw className="h-5 w-5 animate-spin shrink-0" />
            <div>
              <strong className="font-bold">Background Screening Active</strong>: {screeningCounts.queued} queued and {screeningCounts.processing} processing project(s). The dashboard will refresh until each screening completes or fails.
            </div>
          </div>
        )}

        {(activeScreenings.length > 0 || failedScreenings.length > 0) && (
          <div className="glass-card p-5 border border-white/5 bg-white/[0.01] space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">AI Screening Activity</h3>
            <div className="space-y-2">
              {[...activeScreenings, ...failedScreenings].map((submission) => {
                const state = getScreeningState(submission);
                const stateStyles = {
                  queued: "bg-amber-500/10 text-amber-400 border-amber-500/20",
                  processing: "bg-blue-500/10 text-blue-400 border-blue-500/20",
                  failed: "bg-red-500/10 text-red-400 border-red-500/20",
                };
                return (
                  <div key={submission._id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-xl border border-white/5 bg-slate-950/40 px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-200 truncate">{submission.projectTitle || "Untitled submission"}</p>
                      {state === "failed" && (submission.screeningLastError || submission.aiFeedback) && (
                        <p className="text-[10px] text-red-300/80 mt-1 break-words">{submission.screeningLastError || submission.aiFeedback}</p>
                      )}
                    </div>
                    <span className={`self-start sm:self-auto shrink-0 rounded-full border px-2 py-1 text-[9px] font-bold uppercase tracking-wider ${stateStyles[state]}`}>
                      {state}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Prompt-Based shortlisting sandbox */}
        <div className="glass-card p-6 border border-emerald-500/20 bg-emerald-950/5 space-y-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-emerald-400" />
            <h3 className="font-bold text-slate-200 text-sm">Natural Language Shortlisting Sandbox</h3>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Prompt gpt-4o to automatically extract, filter, and shortlist candidate finalists based on natural language guidelines.
          </p>

          <form onSubmit={handleAiShortlistSubmit} className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              required
              value={shortlistPrompt}
              onChange={(e) => setShortlistPrompt(e.target.value)}
              placeholder="e.g. Shortlist top projects with technical score above 8, prioritize ML domain"
              className="flex-1 bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-emerald-500"
            />
            <div className="flex items-center gap-4 sm:gap-2">
              <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-400 shrink-0">
                <input
                  type="checkbox"
                  checked={applyShortlistStatus}
                  onChange={(e) => setApplyShortlistStatus(e.target.checked)}
                  className="rounded border-white/10 bg-slate-950 text-emerald-500 focus:ring-0 cursor-pointer"
                />
                <span>Apply Status to DB</span>
              </label>
              <button
                type="submit"
                disabled={shortlisting}
                className="px-6 py-3 bg-emerald-500 hover:bg-emerald-600 text-white font-bold rounded-xl text-xs uppercase tracking-wider shrink-0 disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {shortlisting ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    <span>Evaluating...</span>
                  </>
                ) : (
                  <span>Query AI Shortlist</span>
                )}
              </button>
            </div>
          </form>

          {shortlistResult && (
            <div className="bg-slate-950/80 border border-white/10 rounded-2xl p-4 space-y-3 animate-in fade-in duration-200">
              <div className="flex justify-between items-center text-xs">
                <span className="font-bold text-slate-300">AI Prompt Selection Summary</span>
                <span className="text-emerald-400 font-bold font-mono">Matched: {shortlistResult.matchedCount}</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed italic">
                "{shortlistResult.rationale}"
              </p>
              {shortlistResult.shortlisted && shortlistResult.shortlisted.length > 0 && (
                <div className="divide-y divide-white/5 max-h-[220px] overflow-y-auto pt-2">
                  {shortlistResult.shortlisted.map((match, idx) => (
                    <div key={match._id} className="py-2 flex justify-between items-center text-xs">
                      <div>
                        <span className="font-bold text-slate-200">{idx + 1}. {match.projectTitle}</span>
                        <span className="text-[10px] text-slate-500 ml-2">({match.aiAnalysis?.domain || "General"})</span>
                      </div>
                      <span className="font-mono text-amber-400 font-bold">{match.aiScore}/100</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Charts Grid */}
        {screenedWithScores.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Score distribution */}
            <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
              <h3 className="font-bold text-slate-200 text-sm">Score Distribution</h3>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={getScoreDistributionData()}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                    <XAxis dataKey="range" stroke="#94a3b8" fontSize={11} />
                    <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                    <Tooltip contentStyle={{ backgroundColor: "#0f172a", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "8px" }} />
                    <Bar dataKey="count" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Domain breakdown */}
            <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
              <h3 className="font-bold text-slate-200 text-sm">Domain Breakdown</h3>
              <div className="h-64 flex flex-col sm:flex-row justify-center items-center gap-4">
                <div className="w-full sm:w-1/2 h-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={getDomainBreakdownData()}
                        cx="50%"
                        cy="50%"
                        innerRadius={60}
                        outerRadius={80}
                        paddingAngle={5}
                        dataKey="value"
                      >
                        {getDomainBreakdownData().map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip contentStyle={{ backgroundColor: "#0f172a", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "8px" }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="w-full sm:w-1/2 flex flex-col gap-2">
                  {getDomainBreakdownData().map((entry, index) => (
                    <div key={entry.name} className="flex items-center gap-2 text-xs">
                      <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
                      <span className="text-slate-300 truncate">{entry.name}</span>
                      <span className="font-mono font-bold ml-auto text-slate-500">({entry.value})</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Analytics Daily Trend */}
        {analytics?.dailyTrend && (
          <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
            <h3 className="font-bold text-slate-200 text-sm">Daily Submission Trend</h3>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={analytics.dailyTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                  <XAxis 
                    dataKey="date" 
                    stroke="#94a3b8" 
                    fontSize={11}
                    tickFormatter={(date) => {
                      const d = new Date(date);
                      return `${d.getMonth() + 1}/${d.getDate()}`;
                    }}
                  />
                  <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                  <Tooltip 
                    contentStyle={{ backgroundColor: "#0f172a", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "8px" }} 
                    labelFormatter={(label) => new Date(label).toLocaleDateString()}
                  />
                  <Line type="monotone" dataKey="count" stroke="#34d399" strokeWidth={2} dot={{ r: 4, fill: "#34d399", strokeWidth: 0 }} activeDot={{ r: 6 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Grouped submission analytics by round and track */}
        {groupedAnalyticsSections(analytics).map((section) => (
          <div key={section.key} className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
            <h3 className="font-bold text-slate-200 text-sm">{section.title}</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-white/10 text-slate-400 font-bold">
                    <th className="pb-3">{section.key === "round" ? "Round" : "Track"}</th>
                    <th className="pb-3">Submissions</th>
                    <th className="pb-3">Screened</th>
                    <th className="pb-3">Shortlisted</th>
                    <th className="pb-3">Average Score</th>
                    <th className="pb-3">Score Range</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {section.rows.map((row) => (
                    <tr key={row.id || row.name} className="hover:bg-white/[0.02] transition-colors">
                      <td className="py-3.5 font-bold text-slate-200">{row.name}</td>
                      <td className="py-3.5 font-mono">{row.total}</td>
                      <td className="py-3.5 font-mono">{row.screened}</td>
                      <td className="py-3.5 font-mono">{row.shortlisted}</td>
                      <td className="py-3.5 font-bold font-mono text-amber-400">{row.screened ? `${row.avgScore}/100` : "N/A"}</td>
                      <td className="py-3.5 font-mono text-slate-400">{scoreRangeLabel(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}

        {/* Top 10 Ranked Submissions Table */}
        <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-slate-200 text-sm">Top AI-Ranked Submissions Leaderboard</h3>
              <p className="text-[11px] text-slate-400">Ranked by weighted heuristic screening scores</p>
            </div>

            {sortedSubmissions.length > 0 && (
              <button
                onClick={() => handleAdvanceTop(10)}
                className="btn-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5 shadow-md shadow-primary/20"
              >
                <Award className="h-3.5 w-3.5" />
                <span>Advance Top 10 to Shortlist & Notify</span>
              </button>
            )}
          </div>
          
          {sortedSubmissions.length === 0 ? (
            <p className="text-xs text-slate-500 italic py-6 text-center">No screened submissions with AI scores available.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-white/10 text-slate-400 font-bold">
                    <th className="pb-3">Rank</th>
                    <th className="pb-3">Project Name</th>
                    <th className="pb-3">Team Name</th>
                    <th className="pb-3">Overall AI Score</th>
                    <th className="pb-3">Tech</th>
                    <th className="pb-3">Design</th>
                    <th className="pb-3">Viability</th>
                    <th className="pb-3">Shortlist Status</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {sortedSubmissions.map((sub, index) => (
                    <tr key={sub._id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="py-3.5 font-bold text-emerald-400">{index + 1}</td>
                      <td className="py-3.5 font-bold text-slate-200">{sub.projectTitle}</td>
                      <td className="py-3.5 text-slate-400">{sub.teamName || "Solo"}</td>
                      <td className="py-3.5 font-bold font-mono text-amber-400">{sub.aiScore}/100</td>
                      <td className="py-3.5 font-mono">{sub.aiAnalysis?.technicalScore || "N/A"}</td>
                      <td className="py-3.5 font-mono">{sub.aiAnalysis?.designScore || "N/A"}</td>
                      <td className="py-3.5 font-mono">{sub.aiAnalysis?.viabilityScore || "N/A"}</td>
                      <td className="py-3.5">
                        <span className={`px-2 py-0.5 rounded-full font-bold text-[9px] uppercase tracking-wider ${
                          sub.shortlistStatus === "shortlisted"
                            ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                            : sub.shortlistStatus === "rejected"
                            ? "bg-red-500/10 text-red-400 border border-red-500/20"
                            : "bg-slate-500/10 text-slate-400 border border-slate-500/20"
                        }`}>
                          {sub.shortlistStatus}
                        </span>
                      </td>
                      <td className="py-3.5 text-right space-x-2">
                        <button
                          onClick={() => setSelectedSub(sub)}
                          className="p-1 bg-white/5 hover:bg-white/10 rounded border border-white/10 hover:text-white"
                          title="View Assessment details"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                        {sub.shortlistStatus !== "shortlisted" ? (
                          <button
                            onClick={() => handleUpdateStatus(sub._id, "shortlisted")}
                            className="p-1 bg-emerald-500/10 hover:bg-emerald-500 text-emerald-400 hover:text-white rounded border border-emerald-500/20"
                            title="Promote to Shortlist"
                          >
                            <CheckCircle className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <button
                            onClick={() => handleUpdateStatus(sub._id, "rejected")}
                            className="p-1 bg-red-500/10 hover:bg-red-500 text-red-400 hover:text-white rounded border border-red-500/20"
                            title="Reject Project"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => handleReScreen(sub._id)}
                          className="p-1 bg-violet-600/10 hover:bg-violet-600 text-violet-400 hover:text-white rounded border border-violet-600/20"
                          title="Re-run AI analysis"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Selected Submission Detail Modal */}
      {selectedSub && (
        <div
          onClick={() => setSelectedSub(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-300"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-2xl max-h-[85vh] overflow-y-auto glass-card p-6 sm:p-8 border border-white/10 bg-slate-900/95 space-y-6 animate-in zoom-in-95 duration-200"
          >
            {/* Close */}
            <button
              onClick={() => setSelectedSub(null)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 hover:bg-white/5 rounded-lg transition-colors"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="border-b border-white/5 pb-3">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider bg-white/5 border border-white/10 px-2 py-0.5 rounded text-slate-400">
                  {selectedSub.aiAnalysis?.domain || "General"}
                </span>
                <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
                  selectedSub.status === "shortlisted" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-slate-500/10 text-slate-400"
                }`}>
                  Status: {selectedSub.status}
                </span>
              </div>
              <h3 className="text-xl font-bold text-white mt-2">{selectedSub.projectTitle}</h3>
              <p className="text-xs text-slate-500 mt-1">Submitted by {selectedSub.teamName || "Solo"} • File: {selectedSub.fileName}</p>
            </div>

            {/* Assessment Scores Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="bg-slate-950/50 border border-white/5 rounded-xl p-3 text-center">
                <p className="text-[9px] uppercase tracking-wider text-slate-500">Overall AI</p>
                <p className="text-xl font-bold font-mono text-amber-400 mt-1">{selectedSub.aiScore !== null ? `${selectedSub.aiScore}/100` : "N/A"}</p>
              </div>
              <div className="bg-slate-950/50 border border-white/5 rounded-xl p-3 text-center">
                <p className="text-[9px] uppercase tracking-wider text-slate-500">Technical</p>
                <p className="text-xl font-bold font-mono text-white mt-1">{selectedSub.aiAnalysis?.technicalScore || "N/A"}/10</p>
              </div>
              <div className="bg-slate-950/50 border border-white/5 rounded-xl p-3 text-center">
                <p className="text-[9px] uppercase tracking-wider text-slate-500">Design</p>
                <p className="text-xl font-bold font-mono text-white mt-1">{selectedSub.aiAnalysis?.designScore || "N/A"}/10</p>
              </div>
              <div className="bg-slate-950/50 border border-white/5 rounded-xl p-3 text-center">
                <p className="text-[9px] uppercase tracking-wider text-slate-500">Viability</p>
                <p className="text-xl font-bold font-mono text-white mt-1">{selectedSub.aiAnalysis?.viabilityScore || "N/A"}/10</p>
              </div>
              <div className="bg-slate-950/50 border border-white/5 rounded-xl p-3 text-center col-span-2 sm:col-span-1">
                <p className="text-[9px] uppercase tracking-wider text-slate-500">Novelty</p>
                <p className="text-xl font-bold font-mono text-white mt-1">{selectedSub.aiAnalysis?.noveltyScore || "N/A"}/10</p>
              </div>
            </div>

            {/* AI feedback summary */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-emerald-400 uppercase tracking-wider">AI Heuristic Summary</h4>
              <p className="text-xs text-slate-300 leading-relaxed bg-slate-950/40 p-4 border border-white/5 rounded-xl italic">
                "{selectedSub.aiAnalysis?.summary || selectedSub.projectDescription}"
              </p>
            </div>

            {/* Strengths & Weaknesses */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Strengths</h4>
                {selectedSub.aiAnalysis?.strengths && selectedSub.aiAnalysis.strengths.length > 0 ? (
                  <ul className="space-y-1.5">
                    {selectedSub.aiAnalysis.strengths.map((str, idx) => (
                      <li key={idx} className="text-xs text-slate-300 flex items-start gap-1.5">
                        <span className="text-emerald-400 font-bold">•</span>
                        <span>{str}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[10px] text-slate-500 italic">No specific strengths annotated.</p>
                )}
              </div>

              <div className="space-y-2">
                <h4 className="text-xs font-bold text-red-400 uppercase tracking-wider">Areas for Improvement</h4>
                {selectedSub.aiAnalysis?.weaknesses && selectedSub.aiAnalysis.weaknesses.length > 0 ? (
                  <ul className="space-y-1.5">
                    {selectedSub.aiAnalysis.weaknesses.map((weak, idx) => (
                      <li key={idx} className="text-xs text-slate-300 flex items-start gap-1.5">
                        <span className="text-red-400 font-bold">•</span>
                        <span>{weak}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[10px] text-slate-500 italic">No specific weaknesses annotated.</p>
                )}
              </div>
            </div>

            {/* Shortlist recommendations details */}
            {selectedSub.aiAnalysis?.shortlistReason && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-violet-400 uppercase tracking-wider">Shortlist Recommendation</h4>
                <div className="bg-violet-950/20 border border-violet-500/10 p-4 rounded-xl text-xs text-slate-300 leading-relaxed">
                  <span className="font-bold text-violet-400">Verdict:</span> {selectedSub.aiAnalysis.shortlistRecommendation ? "Shortlist Candidate" : "Hold"}
                  <p className="mt-1 font-mono text-[10.5px] leading-relaxed text-slate-400">{selectedSub.aiAnalysis.shortlistReason}</p>
                </div>
              </div>
            )}

            {/* Extracted Text Preview */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Parsed Document Text Content Preview</h4>
              <div className="bg-slate-950/60 p-4 border border-white/5 rounded-xl max-h-[150px] overflow-y-auto text-[10px] font-mono text-slate-500 whitespace-pre-wrap leading-relaxed">
                {selectedSub.extractedText || "No text content was parsed from this deliverable."}
              </div>
            </div>

            {/* Judge Manual Score Override Section */}
            <div className="p-4 rounded-xl bg-slate-950/70 border border-primary/20 space-y-3">
              <h4 className="text-xs font-bold text-primary uppercase tracking-wider flex items-center gap-1.5">
                <Settings className="h-3.5 w-3.5" />
                <span>Judge / Organizer Score Override</span>
              </h4>
              <form onSubmit={handleJudgeOverride} className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-400">Custom Final Score (0-100)</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={overrideScore}
                      onChange={(e) => setOverrideScore(e.target.value)}
                      placeholder={selectedSub.aiScore || "e.g. 88"}
                      className="w-full mt-1 bg-slate-900 border border-white/10 rounded-lg p-2 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-400">Override Reason / Notes</label>
                    <input
                      type="text"
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="e.g. Exceptional live prototype demo"
                      className="w-full mt-1 bg-slate-900 border border-white/10 rounded-lg p-2 text-xs text-white"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={isOverriding || overrideScore === ""}
                  className="px-3 py-1.5 bg-primary/20 hover:bg-primary border border-primary/30 text-primary hover:text-white rounded-lg text-xs font-bold transition-all disabled:opacity-40"
                >
                  {isOverriding ? "Saving..." : "Apply Score Override"}
                </button>
              </form>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap gap-2 pt-2 border-t border-white/5">
              <button
                onClick={() => {
                  handleUpdateStatus(selectedSub._id, "shortlisted");
                }}
                className="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white font-bold rounded-xl text-xs uppercase"
              >
                Promote to Shortlist
              </button>
              <button
                onClick={() => {
                  handleUpdateStatus(selectedSub._id, "rejected");
                }}
                className="px-4 py-2 bg-red-500/10 hover:bg-red-500 text-red-400 hover:text-white rounded-xl border border-red-500/20 text-xs uppercase"
              >
                Reject Project
              </button>
              <button
                onClick={() => {
                  setSelectedSub(null);
                  handleReScreen(selectedSub._id);
                }}
                className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-xs uppercase"
              >
                Re-Screen Project
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AiOrganizerDashboard;
