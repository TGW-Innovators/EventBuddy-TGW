import React, { useState, useEffect } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import api from "../services/api";
import { toast } from "react-hot-toast";
import {
  Zap, ArrowLeft, Upload, FileText, Trash2, Award, HelpCircle,
  Github, Globe, Video, CheckCircle2, Eye, Sparkles, AlertCircle, Save
} from "lucide-react";
import Navbar from "../components/layout/Navbar";
import { validateSubmissionFile, submissionUploadPolicy } from "../utils/submissionUpload.js";
import {
  clearSubmissionDraft,
  loadSubmissionDraft,
  isRoundOpen,
  resolveEventLoadResult,
  resolveRoundIdForDraft,
  resolveRoundsLoadResult,
  saveSubmissionDraft,
} from "../utils/submissionDraft.js";
import {
  getEffectiveSubmissionRequirements,
  validateSubmissionDeliverables,
} from "../utils/roundRequirements.js";

const EventSubmit = () => {
  const params = useParams();
  const eventId = params.eventId || params.id;
  const navigate = useNavigate();

  // Event metadata state
  const [event, setEvent] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [rounds, setRounds] = useState([]);
  const [isPageLoading, setIsPageLoading] = useState(true);
  const [eventLoadError, setEventLoadError] = useState(null);
  const [retryKey, setRetryKey] = useState(0);
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [roundsLoaded, setRoundsLoaded] = useState(false);

  // Form states
  const [projectTitle, setProjectTitle] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [trackId, setTrackId] = useState("");
  const [roundId, setRoundId] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [demoUrl, setDemoUrl] = useState("");
  const [videoUrl, setVideoUrl] = useState("");

  const [selectedFile, setSelectedFile] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  const openRounds = rounds.filter((round) => isRoundOpen(round));
  // A restored draft can point to a round that has closed since it was saved.
  const closedRound = rounds.find((round) => String(round._id) === roundId && !isRoundOpen(round));
  const closedRoundMessage = closedRound
    ? `"${closedRound.name}" is closed. Choose another round or General Submission.`
    : "";

  // Restore draft from localStorage
  useEffect(() => {
    setDraftHydrated(false);
    if (!eventId) return;
    const d = loadSubmissionDraft(localStorage, eventId);
    if (d) {
      if (d.projectTitle) setProjectTitle(d.projectTitle);
      if (d.projectDescription) setProjectDescription(d.projectDescription);
      if (d.repoUrl) setRepoUrl(d.repoUrl);
      if (d.demoUrl) setDemoUrl(d.demoUrl);
      if (d.videoUrl) setVideoUrl(d.videoUrl);
      if (d.trackId) setTrackId(d.trackId);
      if (d.roundId) setRoundId(d.roundId);
      toast("Restored previously saved draft!", { icon: "📝" });
    }
    setDraftHydrated(true);
  }, [eventId]);

  // Validate a restored round against the loaded rounds before saving it back.
  useEffect(() => {
    if (!draftHydrated || !roundsLoaded) return;
    setRoundId((current) => resolveRoundIdForDraft(current, rounds));
  }, [draftHydrated, roundsLoaded, rounds]);

  // Auto-save draft on changes. It does not wait for rounds: roundId keeps the
  // saved choice until the rounds load and the effect above can check it.
  useEffect(() => {
    if (!eventId || !draftHydrated) return;
    saveSubmissionDraft(localStorage, eventId, {
      projectTitle,
      projectDescription,
      repoUrl,
      demoUrl,
      videoUrl,
      trackId,
      roundId,
    });
  }, [
    projectTitle,
    projectDescription,
    repoUrl,
    demoUrl,
    videoUrl,
    trackId,
    roundId,
    eventId,
    draftHydrated,
  ]);

  useEffect(() => {
    let active = true;
    setIsPageLoading(true);
    setEvent(null);
    setEventLoadError(null);
    setRoundsLoaded(false);

    const fetchEventDetails = async () => {
      if (!eventId || eventId === "undefined") {
        toast.error("Invalid or missing event ID.");
        setIsPageLoading(false);
        navigate("/participant");
        return;
      }

      try {
        const [evRes, trkRes, rndRes] = await Promise.allSettled([
          api.get(`/events/${eventId}`),
          api.get(`/tracks/event/${eventId}`),
          api.get(`/rounds/event/${eventId}`),
        ]);

        if (!active) return;

        const eventResult = resolveEventLoadResult(evRes);
        if (!eventResult.loaded) {
          setEventLoadError(eventResult.error);
          return;
        }

        setEvent(eventResult.event);

        // Optional metadata failures stay separate from a fatal event-load failure.
        if (trkRes.status === "fulfilled" && trkRes.value?.data?.success) {
          setTracks(trkRes.value.data.tracks || []);
        }
        const roundsResult = resolveRoundsLoadResult(rndRes);
        if (roundsResult.loaded) {
          setRounds(roundsResult.rounds);
          setRoundsLoaded(true);
        }
      } catch {
        if (!active) return;
        setEventLoadError({
          kind: "network",
          status: null,
          message: "Unable to load event details. Check your connection and try again.",
        });
      } finally {
        if (active) setIsPageLoading(false);
      }
    };

    fetchEventDetails();
    return () => {
      active = false;
    };
  }, [eventId, navigate, retryKey]);

  const processFile = (file) => {
    if (!file) return;

    const validationError = validateSubmissionFile(file);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    setSelectedFile(file);
    toast.success(`Selected deliverable: ${file.name}`);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  const activeRound = rounds.find((r) => r._id === roundId) || null;
  const activeRequirements = getEffectiveSubmissionRequirements(activeRound);
  const deliverableValidation = validateSubmissionDeliverables(activeRequirements, {
    projectTitle,
    projectDescription,
    repoUrl,
    demoUrl,
    videoUrl,
    selectedFile,
  });

  const handleSubmit = async (e) => {
    e?.preventDefault();

    if (!event) {
      toast.error("Event details must be loaded before submitting.");
      return;
    }

    if (!projectTitle.trim() || !projectDescription.trim()) {
      toast.error("Project title and description are required.");
      return;
    }

    if (closedRound) {
      toast.error(closedRoundMessage);
      return;
    }

    if (!deliverableValidation.valid) {
      toast.error(deliverableValidation.message);
      return;
    }

    setIsSubmitting(true);
    setUploadProgress(20);

    const formData = new FormData();
    formData.append("projectTitle", projectTitle.trim());
    formData.append("projectDescription", projectDescription.trim());
    if (selectedFile) {
      formData.append("file", selectedFile);
    }
    if (trackId) formData.append("trackId", trackId);
    if (roundId) formData.append("roundId", roundId);
    if (repoUrl) formData.append("repoUrl", repoUrl.trim());
    if (demoUrl) formData.append("demoUrl", demoUrl.trim());
    if (videoUrl) formData.append("videoUrl", videoUrl.trim());

    try {
      setUploadProgress(60);
      const res = await api.post(`/submissions/event/${eventId}`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      setUploadProgress(100);
      if (res.data?.success) {
        // Clear draft
        clearSubmissionDraft(localStorage, eventId);

        toast.custom(
          (t) => (
            <div
              className={`${
                t.visible ? "animate-in fade-in zoom-in-95" : "animate-out fade-out zoom-out-95"
              } max-w-md w-full bg-slate-900 border border-primary/40 shadow-2xl rounded-2xl p-4 flex items-center gap-3 text-white pointer-events-auto`}
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-secondary">
                <Sparkles className="h-5 w-5 text-white" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-bold text-primary uppercase tracking-widest">
                  Submission Received
                </p>
                <p className="text-sm font-semibold truncate text-white">
                  AI Screening started for "{projectTitle}"!
                </p>
              </div>
            </div>
          ),
          { duration: 5000 }
        );

        navigate("/participant");
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to upload submission.");
    } finally {
      setIsSubmitting(false);
      setUploadProgress(0);
    }
  };

  if (isPageLoading) {
    return (
      <div className="min-h-screen bg-dashboard flex items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (eventLoadError || !event) {
    const errorTitle =
      eventLoadError?.kind === "not_found"
        ? "Event Not Found"
        : eventLoadError?.kind === "unauthorized"
        ? "Access Denied"
        : "Unable to Load Event";

    return (
      <div className="min-h-screen bg-dashboard text-slate-100 relative selection:bg-primary/30">
        <Navbar />
        <main className="max-w-2xl mx-auto px-4 sm:px-6 pt-28 pb-16 relative z-10">
          <div
            role="alert"
            className="glass-card border border-red-500/30 p-8 rounded-3xl bg-slate-900/80 text-center space-y-5"
          >
            <div className="w-14 h-14 rounded-2xl bg-red-500/15 text-red-400 flex items-center justify-center mx-auto">
              <AlertCircle className="h-7 w-7" />
            </div>
            <div className="space-y-2">
              <h1 className="text-2xl font-black text-white tracking-tight">{errorTitle}</h1>
              <p className="text-sm text-slate-400">
                {eventLoadError?.message || "Event details could not be loaded for submission."}
              </p>
            </div>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setRetryKey((current) => current + 1)}
                className="w-full sm:w-auto btn-primary px-6 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider"
              >
                Try Again
              </button>
              <Link
                to="/participant"
                className="w-full sm:w-auto px-6 py-2.5 rounded-xl border border-white/10 hover:bg-white/5 text-xs font-bold uppercase tracking-wider text-slate-200 transition-colors"
              >
                Back to Dashboard
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-dashboard text-slate-100 relative selection:bg-primary/30">
      <Navbar />

      <main className="max-w-4xl mx-auto px-4 sm:px-6 pt-24 pb-16 relative z-10 space-y-8">
        
        {/* Top bar */}
        <div className="flex items-center justify-between">
          <Link
            to="/participant"
            className="inline-flex items-center gap-2 text-xs font-bold text-slate-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Dashboard</span>
          </Link>

          <span className="text-[10px] font-mono text-slate-500 flex items-center gap-1">
            <Save className="h-3 w-3 text-emerald-400" /> Auto-saving draft
          </span>
        </div>

        {/* Header Glass Card */}
        <div className="glass-card border border-primary/30 p-6 sm:p-8 rounded-3xl bg-gradient-to-r from-slate-900/90 via-slate-900/60 to-primary/10 space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-[10px] uppercase font-black px-2.5 py-0.5 rounded-md bg-primary/20 text-primary border border-primary/30">
              {event?.category || "Hackathon"}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
            Submit Project Deliverable
          </h1>
          <p className="text-xs text-slate-400">
            For <strong className="text-white font-semibold">"{event?.title}"</strong>. Deliverables will be screened by the AI Evaluation Engine according to the round rubrics.
          </p>
        </div>

        {/* Main Form */}
        <form onSubmit={handleSubmit} className="space-y-6">
          
          {/* Project Details Section */}
          <div className="glass-card border border-white/10 p-6 rounded-2xl space-y-4">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-2">
              <FileText className="h-4 w-4 text-primary" />
              <span>1. Project Information</span>
            </h3>

            <div className="space-y-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Project Title *</label>
                <input
                  type="text"
                  required
                  value={projectTitle}
                  onChange={(e) => setProjectTitle(e.target.value)}
                  placeholder="e.g. NeuralScan — Decentralized Medical Diagnostics"
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-3 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Project Summary & Problem Solved *</label>
                <textarea
                  rows={4}
                  required
                  value={projectDescription}
                  onChange={(e) => setProjectDescription(e.target.value)}
                  placeholder="Detail the problem statement, technical stack, architecture overview, and novelty of your solution..."
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-3 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-primary leading-relaxed"
                />
              </div>

              {tracks.length > 0 && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Challenge Track (Optional)</label>
                  <select
                    value={trackId}
                    onChange={(e) => setTrackId(e.target.value)}
                    className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none"
                  >
                    <option value="">General Track / Open Innovation</option>
                    {tracks.map((t) => (
                      <option key={t._id} value={t._id}>{t.name}</option>
                    ))}
                  </select>
                </div>
              )}

              {(openRounds.length > 0 || closedRound) && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Submission Round (Optional)</label>
                  <select
                    value={closedRound ? "closed" : roundId}
                    onChange={(e) => setRoundId(e.target.value)}
                    className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none"
                  >
                    {closedRound && <option value="closed" disabled>Choose a round</option>}
                    <option value="">General Submission / No Specific Round</option>
                    {openRounds.map((round) => (
                      <option key={round._id} value={round._id}>{round.name}</option>
                    ))}
                  </select>
                  {closedRound && (
                    <p role="alert" className="mt-1 text-[11px] text-amber-400">{closedRoundMessage}</p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Links Section */}
          <div className="glass-card border border-white/10 p-6 rounded-2xl space-y-4">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-2">
              <Globe className="h-4 w-4 text-secondary" />
              <span>2. Deliverable Links & Demos</span>
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400 flex items-center gap-1">
                  <Github className="h-3 w-3" /> Code Repository{" "}
                  {activeRequirements.requireRepoUrl ? "*" : "(Optional)"}
                </label>
                <input
                  type="url"
                  required={activeRequirements.requireRepoUrl}
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/org/repo"
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white placeholder-slate-600 font-mono"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400 flex items-center gap-1">
                  <Globe className="h-3 w-3" /> Live Demo URL{" "}
                  {activeRequirements.requireDemoUrl ? "*" : "(Optional)"}
                </label>
                <input
                  type="url"
                  required={activeRequirements.requireDemoUrl}
                  value={demoUrl}
                  onChange={(e) => setDemoUrl(e.target.value)}
                  placeholder="https://app.yourdomain.dev"
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white placeholder-slate-600 font-mono"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400 flex items-center gap-1">
                  <Video className="h-3 w-3" /> Demo Video URL{" "}
                  {activeRequirements.requireVideoUrl ? "*" : "(Optional)"}
                </label>
                <input
                  type="url"
                  required={activeRequirements.requireVideoUrl}
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  placeholder="https://youtu.be/... or Loom"
                  className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white placeholder-slate-600 font-mono"
                />
              </div>
            </div>
          </div>

          {/* Drag & Drop File Upload Section */}
          <div className="glass-card border border-white/10 p-6 rounded-2xl space-y-4">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-2">
              <Upload className="h-4 w-4 text-amber-400" />
              <span>
                3. Pitch Deck / Project Document{" "}
                {activeRequirements.requirePitchDeck ? "*" : "(Optional)"}
              </span>
            </h3>

            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`border-2 border-dashed rounded-2xl p-8 text-center transition-all cursor-pointer ${
                isDragging
                  ? "border-primary bg-primary/10"
                  : selectedFile
                  ? "border-emerald-500/50 bg-emerald-500/5"
                  : "border-white/15 bg-slate-950/40 hover:border-white/30"
              }`}
              onClick={() => document.getElementById("deliverable_file_input").click()}
            >
              <input
                id="deliverable_file_input"
                type="file"
                className="hidden"
                accept={submissionUploadPolicy.acceptAttribute}
                onChange={(e) => processFile(e.target.files[0])}
              />

              {selectedFile ? (
                <div className="space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto">
                    <CheckCircle2 className="h-6 w-6" />
                  </div>
                  <p className="text-sm font-bold text-white">{selectedFile.name}</p>
                  <p className="text-xs text-slate-500 font-mono">
                    {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB • Ready for AI extraction
                  </p>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedFile(null);
                    }}
                    className="text-xs text-red-400 hover:text-red-300 font-semibold inline-flex items-center gap-1 pt-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Remove file
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-white/5 text-slate-400 flex items-center justify-center mx-auto">
                    <Upload className="h-6 w-6" />
                  </div>
                  <p className="text-xs font-bold text-white">
                    Drag and drop your pitch deck or archive here, or <span className="text-primary underline">browse files</span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Supports PDF and PPTX (Max 10 MB)
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Progress Bar (during upload) */}
          {isSubmitting && (
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-400 font-mono">
                <span>Uploading deliverable and enqueuing AI screening...</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="w-full bg-slate-950 rounded-full h-2 overflow-hidden border border-white/10">
                <div
                  className="bg-primary h-full transition-all duration-300"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          {/* Form Actions */}
          <div className="flex flex-col sm:flex-row items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setIsPreviewOpen(true)}
              disabled={!deliverableValidation.valid}
              className="w-full sm:w-auto px-5 py-3 rounded-xl border border-white/10 hover:bg-white/5 text-xs font-bold uppercase transition-all flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <Eye className="h-4 w-4" />
              <span>Preview Submission</span>
            </button>

            <button
              type="submit"
              disabled={isSubmitting || !deliverableValidation.valid}
              className="w-full sm:w-auto btn-primary px-8 py-3 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-primary/20 disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              <span>{isSubmitting ? "Submitting..." : "Confirm & Submit Project"}</span>
            </button>
          </div>

        </form>

        {/* PREVIEW MODAL */}
        {isPreviewOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
            <div className="glass-card border border-primary/30 p-6 sm:p-8 rounded-3xl max-w-lg w-full bg-slate-900 space-y-4 max-h-[85vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h3 className="text-base font-bold text-white">Submission Preview</h3>
                <button onClick={() => setIsPreviewOpen(false)} className="text-slate-400 hover:text-white">✕</button>
              </div>

              <div className="space-y-3 text-xs text-slate-300">
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500">Project Title</span>
                  <p className="text-sm font-bold text-white">{projectTitle}</p>
                </div>

                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500">Description</span>
                  <p className="leading-relaxed mt-1 text-slate-300">{projectDescription}</p>
                </div>

                {repoUrl && (
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-500">Repository</span>
                    <p className="font-mono text-secondary truncate">{repoUrl}</p>
                  </div>
                )}

                {demoUrl && (
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-500">Live Demo</span>
                    <p className="font-mono text-primary truncate">{demoUrl}</p>
                  </div>
                )}

                {selectedFile && (
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-500">Attached File</span>
                    <p className="font-mono text-emerald-400">{selectedFile.name} ({(selectedFile.size / (1024 * 1024)).toFixed(2)} MB)</p>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-white/5">
                <button
                  type="button"
                  onClick={() => setIsPreviewOpen(false)}
                  className="px-4 py-2 rounded-xl border border-white/10 text-xs font-bold"
                >
                  Edit Further
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPreviewOpen(false);
                    handleSubmit();
                  }}
                  className="btn-primary px-5 py-2 rounded-xl text-xs font-bold"
                >
                  Confirm & Submit
                </button>
              </div>
            </div>
          </div>
        )}

      </main>
    </div>
  );
};

export default EventSubmit;
