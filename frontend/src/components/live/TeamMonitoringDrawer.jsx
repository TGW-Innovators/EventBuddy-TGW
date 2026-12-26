import React, { useState, useEffect, useRef } from "react";
import {
  Users, Search, Filter, Mail, CheckCircle2, Clock, X,
  ExternalLink, MessageSquare, Send, ShieldAlert, Eye, FileText
} from "lucide-react";
import { findRegistrationSubmission } from "../../utils/teamSubmissions.js";
import { sendTeamMessage } from "../../utils/teamMessage.js";
import api from "../../services/api";
import { toast } from "react-hot-toast";

import SubmissionLoadMore from "../features/SubmissionLoadMore";
import { loadMonitoringPage, monitoringComplete } from "../../utils/submissionPages.js";

const TeamMonitoringDrawer = ({ eventId, isOrganizer, socket, isOpen, onClose }) => {
  const [teams, setTeams] = useState([]);
  const [registrationFailed, setRegistrationFailed] = useState(false);
  const [submissions, setSubmissions] = useState([]);
  const [pagination, setPagination] = useState({ currentPage: 0, totalPages: 0, totalCount: 0 });
  const [loadingMore, setLoadingMore] = useState(false);
  const requestRef = useRef(0);
  const [roster, setRoster] = useState({ currentPage: 0, totalPages: 0, totalCount: 0 });
  const complete = monitoringComplete(roster, pagination);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  
  // Direct Message Modal
  const [selectedTeam, setSelectedTeam] = useState(null);
  const [directMessage, setDirectMessage] = useState("");
  const [isSendingMsg, setIsSendingMsg] = useState(false);

  const pendingSend = useRef(false);

  // Submission Preview Modal
  const [previewSubmission, setPreviewSubmission] = useState(null);

  useEffect(() => {
    if (isOpen && eventId) {
      setTeams([]);
      setRoster({ currentPage: 0, totalPages: 0, totalCount: 0 });
      setRegistrationFailed(false);
      setStatusFilter("all");
      setSubmissions([]);
      setPagination({ currentPage: 0, totalPages: 0, totalCount: 0 });
      setSelectedTeam(null);
      setPreviewSubmission(null);
      fetchTeamsAndSubmissions();
    }
    return () => { requestRef.current++; };
  }, [isOpen, eventId]);

  const fetchTeamsAndSubmissions = async (registrationPage = 1, submissionPage = 1) => {
    const request = ++requestRef.current;
    setLoadingMore(true);
    if (registrationPage === 1 && submissionPage === 1) setIsLoading(true);
    try {
      const result = await loadMonitoringPage(api, eventId, { registrationPage, submissionPage, teams, submissions });
      if (request !== requestRef.current) return;
      if (registrationPage === 1) setRegistrationFailed(result.registrationFailed);
      if (result.registrationPagination) setRoster(result.registrationPagination);
      if (result.teams) setTeams(result.teams);
      if (result.rows) {
        setSubmissions(result.rows);
        setPagination(result.pagination);
      }
      if (result.registrationFailed) toast.error("Failed to load registrations. Submissions remain available.");
      if (result.submissionFailed) toast.error("Failed to load submissions. Please retry.");
    } catch (err) {
      if (request === requestRef.current) toast.error("Failed to load team monitoring data. Please retry.");
    } finally {
      if (request === requestRef.current) {
        setIsLoading(false);
        setLoadingMore(false);
      }
    }
  };

  const handleSendTeamMessage = async (e) => {
    e.preventDefault();
    if (!directMessage.trim() || !selectedTeam || pendingSend.current) return;

    pendingSend.current = true;
    setIsSendingMsg(true);
    try {
      await sendTeamMessage(socket, {
        eventId,
        title: `Direct Note for ${selectedTeam.teamName || selectedTeam.participant?.name}`,
        body: directMessage.trim(),
        priority: "urgent",
        targetTeamId: selectedTeam._id,
      });
      toast.success("Message accepted by server.");
      setDirectMessage("");
      setSelectedTeam(null);
    } catch (err) {
      toast.error(err.message || "Failed to send message.");
    } finally {
      pendingSend.current = false;
      setIsSendingMsg(false);
    }
  };

  // Filter teams
  const filteredTeams = teams.filter((t) => {
    const name = (t.teamName || t.participant?.name || "").toLowerCase();
    const matchesSearch = name.includes(searchQuery.toLowerCase());
    const hasSubmission = Boolean(findRegistrationSubmission(t, submissions));

    if (!matchesSearch) return false;
    if (statusFilter === "submitted") return hasSubmission;
    if (statusFilter === "pending") return t.status === "pending";
    if (statusFilter === "confirmed") return complete && t.status === "registered" && !hasSubmission;
    return true;
  });

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-300">
      <div className="absolute inset-y-0 right-0 max-w-full flex pl-10">
        <div className="w-screen max-w-2xl bg-slate-900 border-l border-white/10 p-6 shadow-2xl flex flex-col justify-between overflow-y-auto">
          
          {/* Header */}
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-secondary/20 text-secondary flex items-center justify-center font-bold">
                  <Users className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-white">Live Team Monitoring Drawer</h3>
                  <p className="text-xs text-slate-400">Track active participants, submission progress, and send alerts</p>
                </div>
              </div>

              <button
                onClick={onClose}
                className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-white/5 transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {roster.currentPage > 0 && (
              <SubmissionLoadMore label="registrations" page={roster.currentPage} totalPages={roster.totalPages}
                totalCount={roster.totalCount} count={teams.length} loading={loadingMore}
                onLoadMore={() => fetchTeamsAndSubmissions(roster.currentPage + 1, null)} />
            )}
            <SubmissionLoadMore page={pagination.currentPage} totalPages={pagination.totalPages}
              totalCount={pagination.totalCount} count={submissions.length} loading={loadingMore}
              onLoadMore={() => fetchTeamsAndSubmissions(null, pagination.currentPage + 1)} />
            {!complete && <p role="status" className="text-xs text-slate-400">Load all registration and submission pages to filter confirmed teams without submissions.</p>}
            {!loadingMore && pagination.currentPage === 0 && <button type="button" onClick={() => fetchTeamsAndSubmissions(null, 1)}>Retry submissions</button>}
            {/* Search & Filter bar */}
            <div className="flex flex-col sm:flex-row items-center gap-2">
              <div className="relative flex-1 w-full">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by team or participant name..."
                  className="w-full bg-slate-950 border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-secondary"
                />
              </div>

              <div className="flex gap-1 w-full sm:w-auto">
                {["all", "submitted", "confirmed", "pending"].map((f) => (
                  <button
                    key={f}
                    disabled={f === "confirmed" && !complete}
                    onClick={() => setStatusFilter(f)}
                    className={`px-3 py-2 rounded-xl text-[10px] font-bold uppercase transition-all flex-1 sm:flex-none ${
                      statusFilter === f
                        ? "bg-secondary text-white shadow-sm"
                        : "bg-slate-950 border border-white/10 text-slate-400 hover:text-white"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Teams List */}
          <div className="flex-1 py-6 space-y-3 overflow-y-auto">
            {isLoading ? (
              <div className="flex justify-center py-16">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-secondary border-t-transparent" />
              </div>
            ) : registrationFailed ? (
              <div className="space-y-3">
                <p role="status">Registrations unavailable. Showing loaded submissions instead.</p>
                <button type="button" disabled={loadingMore} onClick={() => fetchTeamsAndSubmissions(1, null)}>Retry registrations</button>
                {submissions.map(sub => (
                  <button key={sub._id} type="button" className="block w-full text-left p-3 border border-white/10 rounded-xl" onClick={() => setPreviewSubmission(sub)}>
                    {sub.projectName || sub.title || sub.teamName || "Submission"} — Preview deliverable
                  </button>
                ))}
              </div>
            ) : filteredTeams.length === 0 ? (
              <div className="text-center py-16 border border-dashed border-white/10 rounded-2xl">
                <Users className="h-10 w-10 text-slate-600 mx-auto mb-2" />
                <p className="text-xs font-bold text-slate-400">No teams found matching current filters.</p>
              </div>
            ) : (
              filteredTeams.map((team) => {
                const isSolo = team.registrationType === "solo";
                const sub = findRegistrationSubmission(team, submissions);

                return (
                  <div
                    key={team._id}
                    className="glass-card border border-white/10 p-4 rounded-2xl hover:border-white/20 transition-all space-y-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-[9px] font-bold uppercase tracking-wider bg-white/5 border border-white/10 px-2 py-0.5 rounded text-slate-400">
                            {isSolo ? "Solo Competitor" : "Team Cohort"}
                          </span>
                          <span className={`text-[9px] font-bold uppercase px-2 py-0.5 rounded border ${
                            team.status === "registered"
                              ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                              : "bg-amber-500/15 text-amber-400 border-amber-500/30"
                          }`}>
                            {team.status}
                          </span>
                          {sub && (
                            <span className="text-[9px] font-bold uppercase bg-blue-500/15 text-blue-400 border border-blue-500/30 px-2 py-0.5 rounded">
                              ✓ Submitted
                            </span>
                          )}
                        </div>

                        <h4 className="text-sm font-bold text-white">
                          {team.teamName || team.participant?.name || "Anonymous Team"}
                        </h4>
                        <p className="text-xs text-slate-400 font-mono">
                          Lead: {team.participant?.name} ({team.participant?.email})
                        </p>
                      </div>

                      {/* Controls */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {sub && (
                          <button
                            onClick={() => setPreviewSubmission(sub)}
                            className="p-2 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded-xl text-xs font-bold"
                            title="Preview Deliverable"
                          >
                            <Eye className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          disabled={isSendingMsg}
                          onClick={() => setSelectedTeam(team)}
                          className="p-2 bg-secondary/15 hover:bg-secondary/25 text-secondary border border-secondary/30 rounded-xl text-xs font-bold"
                          title="Direct Message"
                        >
                          <MessageSquare className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Team Members Roster */}
                    {!isSolo && team.teamMembers?.length > 0 && (
                      <div className="bg-slate-950/60 p-2.5 rounded-xl border border-white/5 space-y-1.5">
                        <span className="text-[9px] font-bold uppercase tracking-wider text-slate-500">
                          Roster ({team.teamMembers.length} Members):
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                          {team.teamMembers.map((m, idx) => (
                            <div key={idx} className="flex items-center justify-between text-[11px] text-slate-300">
                              <span className="truncate pr-1">• {m.name}</span>
                              <span className={`text-[8px] uppercase px-1 rounded ${
                                m.status === "accepted" ? "text-emerald-400" : "text-amber-400"
                              }`}>
                                {m.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Footer stats */}
          <div className="border-t border-white/10 pt-4 flex items-center justify-between text-xs text-slate-400 font-mono">
            <span>Total Teams: {roster.currentPage ? roster.totalCount : "—"}</span>
            <span>Submissions: {pagination.totalCount}</span>
          </div>

        </div>
      </div>

      {/* DIRECT MESSAGE MODAL */}
      {selectedTeam && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
          <div className="glass-card border border-secondary/30 p-6 rounded-2xl max-w-md w-full bg-slate-900 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-white">
                Message {selectedTeam.teamName || selectedTeam.participant?.name}
              </h4>
              <button disabled={isSendingMsg} onClick={() => setSelectedTeam(null)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSendTeamMessage} className="space-y-3">
              <textarea
                rows={4}
                disabled={isSendingMsg}
                required
                value={directMessage}
                onChange={(e) => setDirectMessage(e.target.value)}
                placeholder="Type your direct alert or guidance for this team..."
                className="w-full bg-slate-950 border border-white/10 rounded-xl p-3 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-secondary"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTeam(null)}
                  className="px-3 py-1.5 rounded-xl border border-white/10 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSendingMsg}
                  className="btn-primary px-4 py-1.5 text-xs font-bold flex items-center gap-1"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{isSendingMsg ? "Sending..." : "Send Note"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SUBMISSION PREVIEW MODAL */}
      {previewSubmission && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
          <div className="glass-card border border-primary/30 p-6 rounded-2xl max-w-lg w-full bg-slate-900 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <h4 className="text-base font-bold text-white">{previewSubmission.projectTitle}</h4>
                <p className="text-xs text-slate-400 font-mono">By {previewSubmission.participant?.name || "Unknown participant"}</p>
              </div>
              <button onClick={() => setPreviewSubmission(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-slate-300">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Description</label>
                <p className="mt-1 leading-relaxed">{previewSubmission.projectDescription}</p>
              </div>

              {previewSubmission.repoUrl && (
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Repository Link</label>
                  <p className="mt-1">
                    <a href={previewSubmission.repoUrl} target="_blank" rel="noreferrer" className="text-secondary hover:underline flex items-center gap-1 font-mono">
                      {previewSubmission.repoUrl} <ExternalLink className="h-3 w-3" />
                    </a>
                  </p>
                </div>
              )}

              {previewSubmission.demoUrl && (
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Live Demo URL</label>
                  <p className="mt-1">
                    <a href={previewSubmission.demoUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline flex items-center gap-1 font-mono">
                      {previewSubmission.demoUrl} <ExternalLink className="h-3 w-3" />
                    </a>
                  </p>
                </div>
              )}

              {previewSubmission.aiScore !== null && (
                <div className="p-3 rounded-xl bg-slate-950 border border-primary/30 flex items-center justify-between">
                  <span className="font-bold text-white">AI Screening Score</span>
                  <span className="text-lg font-black text-primary font-mono">{previewSubmission.aiScore}/100</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

export default TeamMonitoringDrawer;
