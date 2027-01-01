import React, { useState, useEffect, useRef, useContext } from "react";
import { useParams, useNavigate } from "react-router-dom";
import api from "../services/api";
import { AuthContext } from "../context/AuthContext";
import { toast } from "react-hot-toast";
import {
  Calendar, MapPin, Link as LinkIcon, Users, ArrowLeft, Tag,
  Trash2, Edit2, Plus, X, Save, FileText, CheckCircle, ExternalLink,
  Award, Eye, Filter, Sparkles, AlertCircle, RefreshCw, Settings
} from "lucide-react";
import EvaluationRubricEditor from "../components/features/EvaluationRubricEditor";
import StatusBadge from "../components/ui/StatusBadge";
import RoundManager from "../components/features/RoundManager";
import ResourceScheduler from "../components/features/ResourceScheduler";
import { canManageEvent } from "../utils/eventPermissions";
import { formatEventDateInputs, resolveEventDateInputs } from "../utils/eventDateInputs";

import SubmissionFilterSelect from "../components/features/SubmissionFilterSelect";
import SubmissionLoadMore from "../components/features/SubmissionLoadMore";
import { keepExistingFilter, submissionPageParams } from "../utils/submissionFilters.js";
import { mergeSubmissionPage } from "../utils/submissionPages.js";

const screeningStates = ["screening_pending", "screening", "screened"];
const submissionFilters = [
  "all", "submitted", ...screeningStates, "under_review", "shortlisted", "rejected", "winner",
];

const EventEdit = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);

  // Tab State
  const [activeTab, setActiveTab] = useState("settings"); // "settings" | "rubric" | "scheduling" | "submissions"

  // Loading States
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Event Details State
  const savedEvent = useRef({});
  const [organizer, setOrganizer] = useState(null);
  const [formData, setFormData] = useState({
    title: "",
    description: "",
    category: "hackathon",
    eventType: "physical",
    location: "",
    virtualLink: "",
    eventStart: "",
    eventEnd: "",
    registrationStart: "",
    registrationEnd: "",
    submissionDeadline: "",
    maxParticipants: "",
    visibility: "public",
    allowSolo: true,
    allowTeam: true,
    minTeamSize: 1,
    maxTeamSize: 4
  });

  // Track State
  const [tracks, setTracks] = useState([]);
  const [trackName, setTrackName] = useState("");
  const [trackDescription, setTrackDescription] = useState("");
  const [editingTrackId, setEditingTrackId] = useState(null);
  const [editTrackName, setEditTrackName] = useState("");
  const [editTrackDescription, setEditTrackDescription] = useState("");

  // Submissions State
  const [submissions, setSubmissions] = useState([]);
  const [submissionsLoading, setSubmissionsLoading] = useState(false);
  const [pagination, setPagination] = useState({ currentPage: 0, totalPages: 0, totalCount: 0 });
  const submissionRequest = useRef(0);
  const [submissionFilter, setSubmissionFilter] = useState("all");
  const [rounds, setRounds] = useState([]);
  const [roundsChecked, setRoundsChecked] = useState(false);
  const [trackFilter, setTrackFilter] = useState("");
  const [roundFilter, setRoundFilter] = useState("");
  const [submissionsReload, setSubmissionsReload] = useState(0);

  // Shortlisting & Screening State
  const [shortlistPrompt, setShortlistPrompt] = useState("");
  const [aiShortlisting, setAiShortlisting] = useState(false);
  const [shortlistRationale, setShortlistRationale] = useState("");
  const [autoMarkShortlisted, setAutoMarkShortlisted] = useState(false);
  const [screeningMap, setScreeningMap] = useState({});

  // Fetch Event details and tracks
  const fetchEventAndTracks = async () => {
    try {
      setIsLoading(true);
      const eventRes = await api.get(`/events/${id}`);
      if (eventRes.data && eventRes.data.success) {
        const ev = eventRes.data.event;
        savedEvent.current = ev;
        setOrganizer(ev.organizer);

        setFormData({
          title: ev.title || "",
          description: ev.description || "",
          category: ev.category || "other",
          eventType: ev.eventType || "physical",
          location: ev.location || "",
          virtualLink: ev.virtualLink || "",
          ...formatEventDateInputs(ev),
          maxParticipants: ev.maxParticipants !== null ? String(ev.maxParticipants) : "",
          visibility: ev.visibility || "public",
          allowSolo: ev.allowSolo !== undefined ? ev.allowSolo : true,
          allowTeam: ev.allowTeam !== undefined ? ev.allowTeam : true,
          minTeamSize: ev.minTeamSize !== undefined ? ev.minTeamSize : 1,
          maxTeamSize: ev.maxTeamSize !== undefined ? ev.maxTeamSize : 4,
          evaluationCriteria: ev.evaluationCriteria || []
        });
      }

      // Fetch tracks
      const tracksRes = await api.get(`/tracks/event/${id}`);
      if (tracksRes.data && tracksRes.data.success) {
        setTracks(tracksRes.data.tracks);
      }

      setIsLoading(false);
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to retrieve event workspace.");
      navigate("/organizer");
    }
  };

  const fetchSubmissions = async (page = 1) => {
    const request = ++submissionRequest.current;
    try {
      setSubmissionsLoading(true);
      const { data } = await api.get(`/submissions/event/${id}`, {
        params: submissionPageParams(page, { trackId: trackFilter, roundId: roundFilter })
      });
      if (request !== submissionRequest.current) return;
      const rows = mergeSubmissionPage(page === 1 ? [] : submissions, data);
      setSubmissions(rows);
      setPagination({ currentPage: data.currentPage, totalPages: data.totalPages, totalCount: data.totalCount });
    } catch (err) {
      if (request === submissionRequest.current) toast.error("Failed to retrieve submissions. Please retry.");
    } finally {
      if (request === submissionRequest.current) setSubmissionsLoading(false);
    }
  };

  useEffect(() => {
    fetchEventAndTracks();
  }, [id]);

  // Rounds are managed in another tab, so read them again whenever this one opens.
  useEffect(() => {
    if (activeTab !== "submissions") return;
    let active = true;
    const fetchRounds = async () => {
      try {
        const { data } = await api.get(`/rounds/event/${id}`);
        if (active && data?.success) {
          setRounds(data.rounds);
          setRoundFilter((current) => keepExistingFilter(current, data.rounds));
        }
      } catch (_) {}
      if (active) setRoundsChecked(true);
    };
    fetchRounds();
    return () => { active = false; setRoundsChecked(false); };
  }, [activeTab, id]);

  // A round picked on an earlier visit may be deleted by now, so it waits for the new list.
  const filtersReady = !roundFilter || roundsChecked;

  useEffect(() => {
    if (activeTab === "submissions") {
      setSubmissions([]);
      setPagination({ currentPage: 0, totalPages: 0, totalCount: 0 });
      if (filtersReady) fetchSubmissions();
      else setSubmissionsLoading(true);
    }
    return () => { submissionRequest.current++; };
  }, [activeTab, id, trackFilter, roundFilter, filtersReady, submissionsReload]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value
    }));
  };

  const handleUpdateEvent = async (e) => {
    e.preventDefault();
    setErrorMsg("");

    // Participation validations
    if (!formData.allowSolo && !formData.allowTeam) {
      setErrorMsg("You must allow either Solo or Team participation formats.");
      return;
    }

    if (formData.allowTeam && parseInt(formData.minTeamSize) > parseInt(formData.maxTeamSize)) {
      setErrorMsg("Maximum team size cannot be smaller than minimum team size.");
      return;
    }

    // Date validations
    const eventDates = resolveEventDateInputs(formData, savedEvent.current);
    const { eventStart: start, eventEnd: end, registrationStart, registrationEnd, submissionDeadline } = eventDates;

    if (!start || !end || Object.values(eventDates).some((date) => date && Number.isNaN(date.getTime()))) {
      setErrorMsg("Please enter valid event dates and times.");
      return;
    }

    if (start >= end) {
      setErrorMsg("Event start date must occur before the event end date.");
      return;
    }

    if (registrationStart && registrationEnd) {
      if (registrationStart >= registrationEnd) {
        setErrorMsg("Registration start date must occur before the registration end date.");
        return;
      }
      if (registrationEnd > start) {
        setErrorMsg("Registration must conclude before the event start date.");
        return;
      }
    }

    if (submissionDeadline && submissionDeadline > end) {
      setErrorMsg("Submission deadline must occur before the event ends.");
      return;
    }

    setIsSubmitting(true);
    try {
      const parsedData = {
        ...formData,
        ...Object.fromEntries(Object.entries(eventDates).map(([field, date]) => [field, date?.toISOString() ?? null])),
        maxParticipants: formData.maxParticipants ? parseInt(formData.maxParticipants) : null,
        minTeamSize: formData.allowTeam ? parseInt(formData.minTeamSize) : 1,
        maxTeamSize: formData.allowTeam ? parseInt(formData.maxTeamSize) : 4,
      };

      const res = await api.put(`/events/${id}`, parsedData);
      if (res.data && res.data.success) {
        toast.success("Event details updated successfully!");
        navigate("/organizer");
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || "Failed to update event workspace.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Track Actions
  const handleAddTrack = async (e) => {
    e.preventDefault();
    if (!trackName.trim()) {
      toast.error("Track name is required.");
      return;
    }

    try {
      const res = await api.post("/tracks", {
        eventId: id,
        name: trackName.trim(),
        description: trackDescription.trim()
      });

      if (res.data && res.data.success) {
        toast.success("Track added successfully!");
        setTracks((prev) => [...prev, res.data.track]);
        setTrackName("");
        setTrackDescription("");
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to add track.");
    }
  };

  const handleDeleteTrack = async (trackId) => {
    if (!window.confirm("Are you sure you want to remove this track?")) return;
    try {
      const res = await api.delete(`/tracks/${trackId}`);
      if (res.data && res.data.success) {
        toast.success("Track deleted successfully!");
        setTracks((prev) => prev.filter((t) => t._id !== trackId));
        setTrackFilter((current) => (current === trackId ? "" : current));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to remove track.");
    }
  };

  const startEditTrack = (track) => {
    setEditingTrackId(track._id);
    setEditTrackName(track.name);
    setEditTrackDescription(track.description || "");
  };

  const cancelEditTrack = () => {
    setEditingTrackId(null);
    setEditTrackName("");
    setEditTrackDescription("");
  };

  const handleSaveTrackEdit = async (trackId) => {
    if (!editTrackName.trim()) {
      toast.error("Track name is required.");
      return;
    }

    try {
      const res = await api.put(`/tracks/${trackId}`, {
        name: editTrackName.trim(),
        description: editTrackDescription.trim()
      });

      if (res.data && res.data.success) {
        toast.success("Track updated successfully!");
        setTracks((prev) => prev.map((t) => (t._id === trackId ? res.data.track : t)));
        cancelEditTrack();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update track.");
    }
  };

  // Grade Submission Action
  const handleGradeSubmission = async (subId, newStatus) => {
    try {
      const res = await api.put(`/submissions/${subId}/status`, { status: newStatus });
      if (res.data && res.data.success) {
        toast.success(`Submission status set to: ${newStatus.replace("_", " ")}`);
        setSubmissions((prev) =>
          prev.map((s) => (s._id === subId ? { ...s, status: newStatus } : s))
        );
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update submission status.");
    }
  };

  // Run AI Evaluation
  const handleScreenSubmission = async (subId) => {
    try {
      setScreeningMap((prev) => ({ ...prev, [subId]: true }));
      const res = await api.post(`/submissions/${subId}/re-screen`);
      if (res.data && res.data.success) {
        toast.success("AI screening analysis complete!");
        // The response holds plain IDs, so keep the names that were loaded with the row.
        setSubmissions((prev) =>
          prev.map((s) => (s._id === subId
            ? { ...res.data.submission, participant: s.participant, track: s.track, round: s.round }
            : s))
        );
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "AI screening analysis failed.");
    } finally {
      setScreeningMap((prev) => ({ ...prev, [subId]: false }));
    }
  };

  // Generate Prompt Shortlist
  const handleGenerateShortlist = async (e) => {
    e.preventDefault();
    if (!shortlistPrompt.trim()) {
      toast.error("Shortlist prompt cannot be empty.");
      return;
    }

    try {
      setAiShortlisting(true);
      setShortlistRationale("");
      const res = await api.post(`/submissions/event/${id}/ai-shortlist`, {
        prompt: shortlistPrompt.trim(),
        updateStatus: autoMarkShortlisted
      });

      if (res.data && res.data.success) {
        toast.success(`AI shortlisting completed! Matched ${res.data.matchedCount} deliverables.`);
        setShortlistRationale(res.data.rationale);
        
        // Refresh to show updated statuses if autoMark was enabled. The effect does it,
        // because the filters may have changed while this request was running.
        setSubmissionsReload((count) => count + 1);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to run AI shortlisting query.");
    } finally {
      setAiShortlisting(false);
    }
  };

  const formatFileSize = (bytes) => {
    if (!bytes) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const filteredSubmissions = submissions.filter((sub) => {
    if (submissionFilter === "all") return true;
    return sub.status === submissionFilter;
  });

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-dashboard text-white relative overflow-hidden py-12 px-4">
      {/* Background glow overlay */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-primary/5 rounded-full blur-[120px] pointer-events-none" />

      <div className="max-w-6xl mx-auto relative z-10 space-y-6">
        
        {/* Navigation & Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="space-y-1">
            <button
              onClick={() => navigate("/organizer")}
              className="flex items-center gap-1.5 text-slate-400 hover:text-white text-sm font-semibold transition-colors mb-1"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back to Dashboard</span>
            </button>
            <h1 className="text-3xl font-extrabold tracking-tight text-white">
              Event Workspace
            </h1>
            <p className="text-slate-400 text-sm">
              Manage settings, update challenge tracks, and evaluate participant projects with AI OS capabilities.
            </p>
          </div>

          {/* Tab Selection */}
          <div className="flex flex-wrap bg-slate-900/50 border border-white/10 rounded-2xl p-1 shrink-0">
            <button
              onClick={() => setActiveTab("settings")}
              className={`px-4 py-2 rounded-xl text-xs font-semibold tracking-wider uppercase transition-all duration-200 ${
                activeTab === "settings"
                  ? "bg-primary text-white shadow-lg shadow-primary/20"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Settings & Tracks
            </button>
            <button
              onClick={() => setActiveTab("rubric")}
              className={`px-4 py-2 rounded-xl text-xs font-semibold tracking-wider uppercase transition-all duration-200 ${
                activeTab === "rubric"
                  ? "bg-primary text-white shadow-lg shadow-primary/20"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              AI Rubric &amp; Rounds
            </button>
            <button
              onClick={() => setActiveTab("scheduling")}
              className={`px-4 py-2 rounded-xl text-xs font-semibold tracking-wider uppercase transition-all duration-200 ${
                activeTab === "scheduling"
                  ? "bg-primary text-white shadow-lg shadow-primary/20"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Scheduling
            </button>
            <button
              onClick={() => setActiveTab("submissions")}
              className={`px-4 py-2 rounded-xl text-xs font-semibold tracking-wider uppercase transition-all duration-200 ${
                activeTab === "submissions"
                  ? "bg-primary text-white shadow-lg shadow-primary/20"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Submissions ({pagination.totalCount})
            </button>
          </div>
        </div>

        {/* Tab content view switching */}
        {activeTab === "scheduling" ? (
          // ================= SCHEDULING TAB =================
          <ResourceScheduler
            eventId={id}
            event={savedEvent.current}
            canManage={canManageEvent(user, { organizer })}
          />
        ) : activeTab === "rubric" ? (
          // ================= AI RUBRIC & ROUNDS TAB =================
          <div className="space-y-8">
            <div className="glass-card p-6 sm:p-8">
              <EvaluationRubricEditor
                eventId={id}
                initialCriteria={formData.evaluationCriteria || []}
              />
            </div>
            <div className="glass-card p-6 sm:p-8">
              <RoundManager eventId={id} isOrganizer={canManageEvent(user, { organizer })} />
            </div>
          </div>
        ) : activeTab === "settings" ? (
          // =================SETTINGS TAB =================
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            
            {/* Left Column Form */}
            <div className="lg:col-span-2 space-y-6">
              {errorMsg && (
                <div role="alert" id="edit-error" className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
                  {errorMsg}
                </div>
              )}

              <form onSubmit={handleUpdateEvent} aria-describedby={errorMsg ? "edit-error" : undefined} className="glass-card p-6 sm:p-8 space-y-6">
                <h3 className="text-lg font-bold text-primary pb-2 border-b border-white/5">1. Details</h3>
                
                <div className="space-y-1">
                  <label htmlFor="edit-field-1" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Event Title</label>
                  <input id="edit-field-1"
                    type="text"
                    name="title"
                    value={formData.title}
                    onChange={handleChange}
                    className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                    disabled={isSubmitting}
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="edit-field-2" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Description</label>
                  <textarea id="edit-field-2"
                    name="description"
                    value={formData.description}
                    onChange={handleChange}
                    rows={4}
                    className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                    disabled={isSubmitting}
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="edit-field-3" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Category</label>
                    <select id="edit-field-3"
                      name="category"
                      value={formData.category}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                      disabled={isSubmitting}
                    >
                      <option value="hackathon">Hackathon</option>
                      <option value="seminar">Seminar</option>
                      <option value="conference">Conference</option>
                      <option value="workshop">Workshop</option>
                      <option value="competition">Competition</option>
                      <option value="other">Other</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="edit-field-4" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Format</label>
                    <select id="edit-field-4"
                      name="eventType"
                      value={formData.eventType}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                      disabled={isSubmitting}
                    >
                      <option value="physical">Physical</option>
                      <option value="virtual">Virtual</option>
                      <option value="hybrid">Hybrid</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="edit-field-5" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Venue</label>
                    <div className="relative">
                      <MapPin className="absolute left-3.5 top-3.5 h-4.5 w-4.5 text-slate-500" />
                      <input id="edit-field-5"
                        type="text"
                        name="location"
                        value={formData.location}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-slate-900/50 border border-white/10 pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                        disabled={isSubmitting}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="edit-field-6" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Virtual Link</label>
                    <div className="relative">
                      <LinkIcon className="absolute left-3.5 top-3.5 h-4.5 w-4.5 text-slate-500" />
                      <input id="edit-field-6"
                        type="url"
                        name="virtualLink"
                        value={formData.virtualLink}
                        onChange={handleChange}
                        className="w-full rounded-xl bg-slate-900/50 border border-white/10 pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                        disabled={isSubmitting}
                      />
                    </div>
                  </div>
                </div>

                <h3 className="text-lg font-bold text-primary pt-4 pb-2 border-b border-white/5 font-mono">2. Timeline</h3>
                
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="edit-field-7" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Event Start</label>
                    <input id="edit-field-7"
                      type="datetime-local"
                      name="eventStart"
                      value={formData.eventStart}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                      disabled={isSubmitting}
                      required
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="edit-field-8" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Event End</label>
                    <input id="edit-field-8"
                      type="datetime-local"
                      name="eventEnd"
                      value={formData.eventEnd}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                      disabled={isSubmitting}
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="edit-field-9" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Registration Open</label>
                    <input id="edit-field-9"
                      type="datetime-local"
                      name="registrationStart"
                      value={formData.registrationStart}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                      disabled={isSubmitting}
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="edit-field-10" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Registration Close</label>
                    <input id="edit-field-10"
                      type="datetime-local"
                      name="registrationEnd"
                      value={formData.registrationEnd}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                      disabled={isSubmitting}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="edit-field-11" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Submission Deadline</label>
                    <input id="edit-field-11"
                      type="datetime-local"
                      name="submissionDeadline"
                      value={formData.submissionDeadline}
                      onChange={handleChange}
                      className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                      disabled={isSubmitting}
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="edit-field-12" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Max Slots</label>
                    <div className="relative">
                      <Users className="absolute left-3.5 top-3.5 h-4.5 w-4.5 text-slate-500" />
                      <input id="edit-field-12"
                        type="number"
                        name="maxParticipants"
                        value={formData.maxParticipants}
                        onChange={handleChange}
                        min="1"
                        className="w-full rounded-xl bg-slate-900/50 border border-white/10 pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                        disabled={isSubmitting}
                      />
                    </div>
                  </div>
                </div>

                <h3 className="text-lg font-bold text-primary pt-4 pb-2 border-b border-white/5 flex items-center gap-2">
                  <Settings className="h-5 w-5" />
                  <span>3. Event Configuration</span>
                </h3>
                
                <div className="space-y-1">
                  <label htmlFor="edit-field-13" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Visibility</label>
                  <select id="edit-field-13"
                    name="visibility"
                    value={formData.visibility}
                    onChange={handleChange}
                    className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                    disabled={isSubmitting}
                  >
                    <option value="public">Public</option>
                    <option value="private">Private</option>
                  </select>
                </div>

                {/* Solo and Team toggles */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-2">
                  <div className="bg-slate-950/40 border border-white/5 p-4 rounded-xl space-y-2">
                    <div className="flex items-center justify-between">
                      <label htmlFor="allowSolo" className="text-xs font-semibold uppercase tracking-wider text-slate-300 cursor-pointer">
                        Allow Solo Participation
                      </label>
                      <input
                        type="checkbox"
                        id="allowSolo"
                        name="allowSolo"
                        checked={formData.allowSolo}
                        onChange={handleChange}
                        className="rounded bg-slate-900 border-white/10 text-primary focus:ring-primary/50 h-4.5 w-4.5"
                        disabled={isSubmitting}
                      />
                    </div>
                    <p className="text-[10px] text-slate-500">
                      Enables developers to register and work individually.
                    </p>
                  </div>

                  <div className="bg-slate-950/40 border border-white/5 p-4 rounded-xl space-y-2">
                    <div className="flex items-center justify-between">
                      <label htmlFor="allowTeam" className="text-xs font-semibold uppercase tracking-wider text-slate-300 cursor-pointer">
                        Allow Team Participation
                      </label>
                      <input
                        type="checkbox"
                        id="allowTeam"
                        name="allowTeam"
                        checked={formData.allowTeam}
                        onChange={handleChange}
                        className="rounded bg-slate-900 border-white/10 text-primary focus:ring-primary/50 h-4.5 w-4.5"
                        disabled={isSubmitting}
                      />
                    </div>
                    <p className="text-[10px] text-slate-500">
                      Enables team creation and participant invitation flows.
                    </p>
                  </div>
                </div>

                {/* Team Size Limits */}
                {formData.allowTeam && (
                  <div className="bg-slate-950/60 border border-secondary/20 p-4 rounded-xl grid grid-cols-1 sm:grid-cols-2 gap-4 animate-in fade-in slide-in-from-top-2 duration-200">
                    <div className="space-y-1">
                      <label htmlFor="edit-field-14" className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Min Team Members</label>
                      <input id="edit-field-14"
                        type="number"
                        name="minTeamSize"
                        value={formData.minTeamSize}
                        onChange={handleChange}
                        min="1"
                        className="w-full rounded-lg bg-slate-900 border border-white/10 px-3 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-primary"
                        disabled={isSubmitting}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="edit-field-15" className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Max Team Members</label>
                      <input id="edit-field-15"
                        type="number"
                        name="maxTeamSize"
                        value={formData.maxTeamSize}
                        onChange={handleChange}
                        min="1"
                        max="8"
                        className="w-full rounded-lg bg-slate-900 border border-white/10 px-3 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-primary"
                        disabled={isSubmitting}
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  className="w-full btn-primary font-bold py-3.5 mt-4 transition-all duration-300 disabled:opacity-50"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? "Saving changes..." : "Save Workspace Changes"}
                </button>
              </form>
            </div>

            {/* Right Column Track Manager */}
            <div className="space-y-6">
              <div className="glass-card glow-primary p-6">
                <h2 className="text-xl font-bold flex items-center gap-2 mb-4 text-secondary">
                  <Tag className="h-5 w-5" />
                  <span>Event Tracks</span>
                </h2>

                {/* Existing tracks list */}
                <div className="space-y-3 mb-6 max-h-[350px] overflow-y-auto pr-1">
                  {tracks.length === 0 ? (
                    <p className="text-xs text-slate-500 italic text-center py-4 border border-dashed border-white/10 rounded-xl">
                      No challenge tracks added yet. Create one below.
                    </p>
                  ) : (
                    tracks.map((track) => (
                      <div key={track._id} className="border border-white/10 bg-slate-900/30 rounded-xl p-3.5 flex flex-col justify-between transition-all duration-200">
                        {editingTrackId === track._id ? (
                          // Inline Track Editor
                          <div className="space-y-2.5 w-full">
                            <input
                              type="text"
                              aria-label="Edit track name" value={editTrackName}
                              onChange={(e) => setEditTrackName(e.target.value)}
                              className="w-full text-xs rounded-lg bg-slate-800 border border-white/10 px-2.5 py-1.5 text-white focus:outline-none focus:border-primary"
                              placeholder="Track name"
                            />
                            <textarea
                              aria-label="Edit track description" value={editTrackDescription}
                              onChange={(e) => setEditTrackDescription(e.target.value)}
                              className="w-full text-xs rounded-lg bg-slate-800 border border-white/10 px-2.5 py-1.5 text-white focus:outline-none focus:border-primary"
                              placeholder="Description"
                              rows={2}
                            />
                            <div className="flex gap-2 justify-end">
                              <button
                                onClick={cancelEditTrack}
                                className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded"
                                title="Cancel"
                              >
                                <X className="h-4 w-4" />
                              </button>
                              <button
                                onClick={() => handleSaveTrackEdit(track._id)}
                                className="p-1.5 text-secondary hover:bg-secondary/15 rounded"
                                title="Save"
                              >
                                <Save className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        ) : (
                          // Display Track Details
                          <>
                            <div className="flex items-start justify-between">
                              <h4 className="text-sm font-bold text-white leading-tight pr-2">{track.name}</h4>
                              <div className="flex gap-1">
                                <button
                                  onClick={() => startEditTrack(track)}
                                  className="p-1 text-slate-400 hover:text-white rounded"
                                  title="Edit Track"
                                >
                                  <Edit2 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  onClick={() => handleDeleteTrack(track._id)}
                                  className="p-1 text-red-400 hover:text-red-300 rounded"
                                  title="Delete Track"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                            {track.description && (
                              <p className="text-xs text-slate-400 mt-1 leading-relaxed">{track.description}</p>
                            )}
                          </>
                        )}
                      </div>
                    ))
                  )}
                </div>

                {/* Inline add track form */}
                <form onSubmit={handleAddTrack} className="border-t border-white/5 pt-4 space-y-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 font-mono">Add Track</h4>
                  
                  <input
                    type="text"
                    aria-label="Track name" value={trackName}
                    onChange={(e) => setTrackName(e.target.value)}
                    placeholder="Track name (e.g. AI track)"
                    className="w-full text-xs rounded-xl bg-slate-900/50 border border-white/10 px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:border-primary transition-all duration-200"
                  />

                  <textarea
                    aria-label="Track description" value={trackDescription}
                    onChange={(e) => setTrackDescription(e.target.value)}
                    placeholder="Track description details..."
                    rows={2}
                    className="w-full text-xs rounded-xl bg-slate-900/50 border border-white/10 px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:border-primary transition-all duration-200"
                  />

                  <button
                    type="submit"
                    className="w-full py-2 bg-secondary hover:bg-secondary/90 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-all duration-200"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Track</span>
                  </button>
                </form>
              </div>
            </div>
          </div>
        ) : (
          // ================= SUBMISSIONS TAB =================
          <div className="space-y-6">
            
            {/* AI Shortlisting Prompt Panel */}
            <div className="glass-card glow-secondary p-5 border border-primary/20 bg-slate-900/60 space-y-4">
              <h3 className="text-sm font-bold flex items-center gap-2 text-primary">
                <Sparkles className="h-4.5 w-4.5 animate-pulse text-secondary" />
                <span>AI Prompt Shortlist Engine</span>
              </h3>
              <p className="text-xs text-slate-400">
                Filter and shortlist candidate finalists by entering a natural language prompt (e.g. "Select projects with score &gt; 80 prioritizing technical complexity").
              </p>
              
              <form onSubmit={handleGenerateShortlist} className="space-y-3">
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    aria-label="Shortlist prompt" value={shortlistPrompt}
                    onChange={(e) => setShortlistPrompt(e.target.value)}
                    placeholder="e.g. Find projects with score > 80 and prioritize technical complexity"
                    className="flex-1 bg-slate-950 border border-white/10 rounded-xl px-4 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary transition-all"
                  />
                  <button
                    type="submit"
                    disabled={aiShortlisting}
                    className="px-5 py-2.5 bg-gradient-to-br from-primary to-secondary text-white font-bold rounded-xl text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 hover:scale-[1.01] active:scale-[0.99] transition-all disabled:opacity-50 shrink-0"
                  >
                    {aiShortlisting ? (
                      <>
                        <div className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />
                        <span>Processing...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Filter Shortlist</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="autoMark"
                    checked={autoMarkShortlisted}
                    onChange={(e) => setAutoMarkShortlisted(e.target.checked)}
                    className="rounded bg-slate-950 border-white/10 text-primary focus:ring-primary/50"
                  />
                  <label htmlFor="autoMark" className="text-[11px] text-slate-400 cursor-pointer select-none">
                    Automatically mark matched candidate entries as "Shortlisted" in database
                  </label>
                </div>
              </form>

              {shortlistRationale && (
                <div className="p-3.5 rounded-xl bg-slate-950/60 border border-white/5 text-xs text-slate-300 font-mono space-y-1">
                  <p className="font-bold text-slate-400">Generation Rationale:</p>
                  <p className="leading-relaxed text-[11px]">{shortlistRationale}</p>
                </div>
              )}
            </div>

            {/* Filter Bar */}
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-start sm:items-center justify-between gap-4 bg-slate-900/50 border border-white/10 rounded-2xl px-5 py-3.5">
              <div className="flex w-full flex-col sm:flex-row gap-4 empty:hidden">
                <SubmissionFilterSelect id="track-filter" label="Track" allLabel="All tracks"
                  options={tracks} value={trackFilter} onChange={setTrackFilter} />
                <SubmissionFilterSelect id="round-filter" label="Round" allLabel="All rounds"
                  options={rounds} value={roundFilter} onChange={setRoundFilter} />
              </div>
              <div className="flex items-center gap-2 text-sm text-slate-400">
                <Filter className="h-4 w-4" />
                <span>Filter loaded submissions:</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {submissionFilters.map((status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={submissionFilter === status}
                    onClick={() => setSubmissionFilter(status)}
                    className={`px-3 py-1 rounded-xl text-xs font-semibold capitalize transition-all duration-200 ${
                      submissionFilter === status
                        ? "bg-primary text-white"
                        : "bg-white/[0.03] text-slate-400 hover:text-white"
                    }`}
                  >
                    {status.replace("_", " ")}
                  </button>
                ))}
              </div>
            </div>

            <SubmissionLoadMore page={pagination.currentPage} totalPages={pagination.totalPages}
              totalCount={pagination.totalCount} count={submissions.length} loading={submissionsLoading}
              onLoadMore={() => fetchSubmissions(pagination.currentPage + 1)} />
            {!submissionsLoading && pagination.currentPage === 0 && <button type="button" onClick={() => fetchSubmissions()}>Retry submissions</button>}
            {/* Submissions Loader */}
            {submissionsLoading && submissions.length === 0 ? (
              <div className="flex h-40 w-full items-center justify-center border border-dashed border-white/10 rounded-2xl">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-secondary border-t-transparent" />
              </div>
            ) : filteredSubmissions.length === 0 ? (
              <div className="border border-dashed border-white/10 rounded-2xl p-12 text-center">
                <FileText className="h-12 w-12 text-slate-500 mx-auto mb-4" />
                <h3 className="text-lg font-bold">No Submissions</h3>
                <p className="text-slate-500 text-sm mt-2 max-w-sm mx-auto">
                  {submissionFilter !== "all"
                    ? `No loaded projects currently match the '${submissionFilter.replace("_", " ")}' status filter.`
                    : trackFilter || roundFilter
                      ? "No submissions match the selected filters."
                      : "No teams have uploaded deliverables for this event workspace yet."}
                </p>
              </div>
            ) : (
              // Submissions List
              <div className="grid grid-cols-1 gap-6">
                {filteredSubmissions.map((sub) => {
                  const isScreening = !!screeningMap[sub._id];
                  return (
                    <div key={sub._id} className="glass-card border border-white/10 p-6 flex flex-col md:flex-row md:items-start justify-between gap-6 hover:border-white/20 transition-all">
                      
                      {/* Submission Metadata */}
                      <div className="flex-1 min-w-0 space-y-4">
                        
                        {/* Badge header */}
                        <div className="flex items-center gap-3 flex-wrap">
                          <StatusBadge status={sub.status} />
                          {sub.track?.name ? (
                            <span className="text-[10px] font-bold uppercase tracking-wider bg-white/5 border border-white/10 px-2 py-0.5 rounded text-slate-400">
                              Track: {sub.track.name}
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold uppercase tracking-wider bg-white/5 border border-white/10 px-2 py-0.5 rounded text-slate-500">
                              General Track
                            </span>
                          )}
                          {sub.round?.name ? (
                            <span className="text-[10px] font-bold uppercase tracking-wider bg-white/5 border border-white/10 px-2 py-0.5 rounded text-slate-400">
                              Round: {sub.round.name}
                            </span>
                          ) : rounds.length > 0 && (
                            <span className="text-[10px] font-bold uppercase tracking-wider bg-white/5 border border-white/10 px-2 py-0.5 rounded text-slate-500">
                              No Round
                            </span>
                          )}
                          <span className="text-[11px] text-slate-500">
                            Uploaded: {new Date(sub.submittedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                          </span>
                        </div>

                        {/* Project Title & Desc */}
                        <div className="space-y-1">
                          <h3 className="text-lg font-extrabold text-white">{sub.projectTitle}</h3>
                          <p className="text-xs text-slate-400 leading-relaxed whitespace-pre-wrap">{sub.projectDescription}</p>
                        </div>

                        {/* Team Name / Leader */}
                        <div className="bg-slate-950/40 border border-white/5 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div>
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 font-mono">Submitted by</p>
                            <p className="text-xs font-semibold text-slate-300 mt-0.5">
                              {sub.participant?.name} ({sub.participant?.email})
                            </p>
                          </div>
                          {sub.teamName && (
                            <div className="border-t sm:border-t-0 sm:border-l border-white/5 pt-2 sm:pt-0 sm:pl-4">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 font-mono">Team</p>
                              <p className="text-xs font-semibold text-secondary mt-0.5">{sub.teamName}</p>
                            </div>
                          )}
                        </div>

                        {/* Team Members List */}
                        {sub.teamMembers && sub.teamMembers.length > 0 && (
                          <div className="space-y-1.5">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 font-mono">Collaborators ({sub.teamMembers.length}):</p>
                            <div className="flex flex-wrap gap-2">
                              {sub.teamMembers.map((member, idx) => (
                                <span key={idx} className="text-[11px] bg-white/5 border border-white/5 rounded-lg px-2.5 py-1 text-slate-300" title={member.email}>
                                  {member.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* AI evaluation details if processed */}
                        {sub.aiScore !== null && sub.aiScore !== undefined ? (
                          <div className="border border-primary/20 bg-primary/5 rounded-xl p-4 space-y-3 text-xs">
                            <div className="flex items-center justify-between border-b border-primary/10 pb-2">
                              <div className="flex items-center gap-1.5 text-primary font-bold">
                                <Sparkles className="h-4 w-4 text-primary animate-pulse" />
                                <span>AI OS Report Matrix</span>
                              </div>
                              <span className="font-extrabold text-primary font-mono bg-primary/10 px-2 py-0.5 rounded border border-primary/20">
                                Score: {sub.aiScore}/100
                              </span>
                            </div>

                            {/* Domain Breakdown */}
                            <div className="grid grid-cols-3 gap-3 text-[10px] font-mono text-center">
                              <div className="bg-slate-950/40 p-2 rounded-lg border border-white/5">
                                <p className="text-slate-500 uppercase">Technical</p>
                                <p className="font-bold text-slate-200 mt-0.5">{sub.aiDomains?.technical || 0}%</p>
                              </div>
                              <div className="bg-slate-950/40 p-2 rounded-lg border border-white/5">
                                <p className="text-slate-500 uppercase">Design / UI</p>
                                <p className="font-bold text-slate-200 mt-0.5">{sub.aiDomains?.design || 0}%</p>
                              </div>
                              <div className="bg-slate-950/40 p-2 rounded-lg border border-white/5">
                                <p className="text-slate-500 uppercase">Viability</p>
                                <p className="font-bold text-slate-200 mt-0.5">{sub.aiDomains?.viability || 0}%</p>
                              </div>
                            </div>

                            {sub.aiFeedback && (
                              <div className="text-[11px] text-slate-400 leading-relaxed italic bg-slate-950/20 p-2.5 rounded-lg border border-white/5">
                                "{sub.aiFeedback}"
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="border border-dashed border-white/10 rounded-xl p-4 flex items-center justify-between text-xs text-slate-500">
                            <div className="flex items-center gap-2">
                              <AlertCircle className="h-4.5 w-4.5 text-slate-500 shrink-0" />
                              <span>Deliverable presentation has not been scanned by the AI screening pipeline.</span>
                            </div>
                            <button
                              onClick={() => handleScreenSubmission(sub._id)}
                              disabled={isScreening}
                              className="px-3 py-1.5 bg-white/5 hover:bg-white/10 text-white rounded-lg font-bold flex items-center gap-1.5 transition-all text-[11px]"
                            >
                              {isScreening ? (
                                <>
                                  <RefreshCw className="h-3 w-3 animate-spin" />
                                  <span>Screening...</span>
                                </>
                              ) : (
                                <>
                                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                                  <span>Run AI Screening</span>
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Right side download and grade selector */}
                      <div className="flex flex-col sm:flex-row md:flex-col items-stretch sm:items-center md:items-end justify-between gap-4 border-t md:border-t-0 border-white/5 pt-4 md:pt-0 shrink-0">
                        
                        {/* Deliverable File Download */}
                        <a
                          href={sub.fileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center justify-center gap-1.5 px-4 py-2 bg-slate-900 border border-white/10 hover:border-secondary/40 text-slate-300 hover:text-white rounded-xl text-xs font-semibold transition-all shrink-0"
                        >
                          <FileText className="h-4 w-4 text-secondary" />
                          <span className="truncate max-w-32 text-xs">{sub.fileName}</span>
                          <span className="text-[10px] text-slate-500">({formatFileSize(sub.fileSize)})</span>
                          <ExternalLink className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                        </a>

                        {/* Grading Selector dropdown */}
                        <div className="space-y-1 w-full sm:w-48 md:w-full">
                          <label htmlFor={`evaluation-state-${sub._id}`} className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 md:text-right font-mono">
                            Assign Evaluation State
                          </label>
                          <select
                            id={`evaluation-state-${sub._id}`}
                            value={sub.status}
                            onChange={(e) => handleGradeSubmission(sub._id, e.target.value)}
                            className="w-full bg-slate-950 border border-white/10 hover:border-white/20 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary transition-all cursor-pointer"
                          >
                            {screeningStates.includes(sub.status) && (
                              <option value={sub.status} disabled>{sub.status.replace("_", " ")}</option>
                            )}
                            <option value="submitted">Submitted</option>
                            <option value="under_review">Under Review</option>
                            <option value="shortlisted">Shortlisted</option>
                            <option value="winner">Winner / Gold</option>
                            <option value="rejected">Rejected</option>
                          </select>
                        </div>

                        {/* Quick run screening trigger if already evaluated */}
                        {sub.aiScore !== null && sub.aiScore !== undefined && (
                          <button
                            onClick={() => handleScreenSubmission(sub._id)}
                            disabled={isScreening}
                            className="text-[10px] text-slate-500 hover:text-primary font-bold flex items-center gap-1.5 self-end transition-colors"
                          >
                            {isScreening ? (
                              <RefreshCw className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            <span>Re-run AI Analysis</span>
                          </button>
                        )}

                      </div>

                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

      </div>
    </div>
  );
};

// Keyed by event, so filters and loaded rows never carry over to another one.
const EventEditPage = () => {
  const { id } = useParams();
  return <EventEdit key={id} />;
};

export default EventEditPage;
