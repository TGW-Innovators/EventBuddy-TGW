import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../services/api";
import { toast } from "react-hot-toast";
import { Calendar, MapPin, Link as LinkIcon, Users, Tag, AlignLeft, ArrowLeft, Settings, ShieldCheck, X } from "lucide-react";

const EventCreate = () => {
  const navigate = useNavigate();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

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
    minTeamSize: 2,
    maxTeamSize: 4
  });

  const [bannerFile, setBannerFile] = useState(null);
  const [bannerPreview, setBannerPreview] = useState("");

  const handleBannerChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setBannerFile(file);
      setBannerPreview(URL.createObjectURL(file));
    }
  };

  const handleRemoveBanner = () => {
    setBannerFile(null);
    setBannerPreview("");
  };

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value
    }));
  };

  const handleSubmit = async (e) => {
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

    // Logical Date Validations on Client
    const start = new Date(formData.eventStart);
    const end = new Date(formData.eventEnd);

    if (start >= end) {
      setErrorMsg("Event start date must occur before the event end date.");
      return;
    }

    if (formData.registrationStart && formData.registrationEnd) {
      const rStart = new Date(formData.registrationStart);
      const rEnd = new Date(formData.registrationEnd);
      if (rStart >= rEnd) {
        setErrorMsg("Registration start date must occur before the registration end date.");
        return;
      }
      if (rEnd > start) {
        setErrorMsg("Registration must conclude before the event start date.");
        return;
      }
    }

    if (formData.submissionDeadline) {
      const subDead = new Date(formData.submissionDeadline);
      if (subDead > end) {
        setErrorMsg("Submission deadline must occur before the event ends.");
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const parsedData = {
        ...formData,
        maxParticipants: formData.maxParticipants ? parseInt(formData.maxParticipants) : null,
        minTeamSize: formData.allowTeam ? parseInt(formData.minTeamSize) : 2,
        maxTeamSize: formData.allowTeam ? parseInt(formData.maxTeamSize) : 4,
        registrationStart: formData.registrationStart || null,
        registrationEnd: formData.registrationEnd || null,
        submissionDeadline: formData.submissionDeadline || null,
      };

      const res = await api.post("/events", parsedData);
      if (res.data && res.data.success) {
        const eventId = res.data.event._id;

        // Upload banner if provided
        if (bannerFile) {
          try {
            const bannerForm = new FormData();
            bannerForm.append("banner", bannerFile);
            await api.post(`/events/${eventId}/banner`, bannerForm, {
              headers: { "Content-Type": "multipart/form-data" }
            });
          } catch (bannerErr) {
            toast.error("Event created but banner upload failed. You can re-upload from Edit.");
          }
        }

        toast.success("Event created successfully as a Draft!");
        navigate("/organizer");
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || "Failed to create event. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-dashboard text-white relative overflow-hidden py-12 px-4">
      {/* Background glow overlay */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-primary/5 rounded-full blur-[120px] pointer-events-none" />

      <div className="max-w-3xl mx-auto relative z-10">
        {/* Navigation back */}
        <button
          onClick={() => navigate("/organizer")}
          className="flex items-center gap-1.5 text-slate-400 hover:text-white mb-6 text-sm font-semibold transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to dashboard</span>
        </button>

        {/* Title header */}
        <div className="mb-8">
          <h1 className="text-3xl font-extrabold tracking-tight">Host an Event</h1>
          <p className="text-slate-400 mt-2">Fill in details to set up your hackathon or seminar workspace.</p>
        </div>

        {/* Error panel */}
        {errorMsg && (
          <div
            id="event-create-error"
            role="alert"
            aria-live="assertive"
            className="flex items-center gap-2 mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm"
          >
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Creation Form */}
        <form onSubmit={handleSubmit} className="glass-card p-6 sm:p-8 space-y-6">
          
          {/* Section 1: Basic Information */}
          <div className="space-y-4">
            <h3 className="text-lg font-bold text-primary pb-2 border-b border-white/5">1. Basic Info</h3>
            
            <div className="space-y-1">
              <label htmlFor="event-title" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Event Title</label>
              <input
                id="event-title"
                type="text"
                name="title"
                value={formData.title}
                onChange={handleChange}
                placeholder="e.g. CodeSprint 2026 Hackathon"
                aria-invalid={Boolean(errorMsg)}
                aria-describedby={errorMsg ? "event-create-error" : undefined}
                className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                disabled={isSubmitting}
                required
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="event-description" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Description</label>
              <textarea
                id="event-description"
                name="description"
                value={formData.description}
                onChange={handleChange}
                placeholder="Detail event guidelines, tracks, scoring metrics..."
                rows={4}
                aria-invalid={Boolean(errorMsg)}
                aria-describedby={errorMsg ? "event-create-error" : undefined}
                className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Banner Image Upload */}
            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-300">Event Banner Image <span className="text-slate-500 font-normal normal-case">(optional, max 5MB)</span></label>
              {bannerPreview ? (
                <div className="relative rounded-xl overflow-hidden border border-white/10">
                  <img src={bannerPreview} alt="Banner preview" className="w-full h-40 object-cover" />
                  <button type="button" onClick={handleRemoveBanner} className="absolute top-2 right-2 p-1.5 bg-black/60 hover:bg-black/80 border border-white/20 rounded-lg text-white transition-all">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <label htmlFor="bannerInput" className="flex flex-col items-center justify-center w-full h-32 rounded-xl border-2 border-dashed border-white/10 hover:border-primary/40 bg-slate-900/30 cursor-pointer hover:bg-slate-900/50 transition-all">
                  <div className="flex flex-col items-center text-slate-500">
                    <svg className="w-8 h-8 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                    <span className="text-xs font-semibold">Click to upload banner</span>
                    <span className="text-[10px] text-slate-600 mt-1">JPEG, PNG, WebP (max 5MB)</span>
                  </div>
                  <input id="bannerInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" onChange={handleBannerChange} />
                </label>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor="event-category" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Category</label>
                <div className="relative">
                  <select
                    id="event-category"
                    name="category"
                    value={formData.category}
                    onChange={handleChange}
                    className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200 appearance-none"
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
              </div>

              <div className="space-y-1">
                <label htmlFor="event-type" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Event Format</label>
                <select
                  id="event-type"
                  name="eventType"
                  value={formData.eventType}
                  onChange={handleChange}
                  className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                  disabled={isSubmitting}
                >
                  <option value="physical">Physical (In-Person)</option>
                  <option value="virtual">Virtual (Online)</option>
                  <option value="hybrid">Hybrid</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor="event-location" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Venue Address (Physical/Hybrid)</label>
                <div className="relative">
                  <MapPin className="absolute left-3.5 top-3.5 h-4.5 w-4.5 text-slate-500" aria-hidden="true" />
                  <input
                    id="event-location"
                    type="text"
                    name="location"
                    value={formData.location}
                    onChange={handleChange}
                    placeholder="e.g. Science Block Auditorium"
                    className="w-full rounded-xl bg-slate-900/50 border border-white/10 pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                    disabled={isSubmitting}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="event-virtual-link" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Virtual Event Link (Online/Hybrid)</label>
                <div className="relative">
                  <LinkIcon className="absolute left-3.5 top-3.5 h-4.5 w-4.5 text-slate-500" aria-hidden="true" />
                  <input
                    id="event-virtual-link"
                    type="url"
                    name="virtualLink"
                    value={formData.virtualLink}
                    onChange={handleChange}
                    placeholder="https://zoom.us/j/..."
                    className="w-full rounded-xl bg-slate-900/50 border border-white/10 pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                    disabled={isSubmitting}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: Timeline Scheduling */}
          <div className="space-y-4 pt-4">
            <h3 className="text-lg font-bold text-primary pb-2 border-b border-white/5">2. Event Schedule</h3>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor="event-start" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Event Start Date/Time</label>
                <input
                  id="event-start"
                  type="datetime-local"
                  name="eventStart"
                  value={formData.eventStart}
                  onChange={handleChange}
                  className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                  disabled={isSubmitting}
                  required
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="event-end" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Event End Date/Time</label>
                <input
                  id="event-end"
                  type="datetime-local"
                  name="eventEnd"
                  value={formData.eventEnd}
                  onChange={handleChange}
                  className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                  disabled={isSubmitting}
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor="reg-start" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Registration Open Date</label>
                <input
                  id="reg-start"
                  type="datetime-local"
                  name="registrationStart"
                  value={formData.registrationStart}
                  onChange={handleChange}
                  className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="reg-end" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Registration Close Date</label>
                <input
                  id="reg-end"
                  type="datetime-local"
                  name="registrationEnd"
                  value={formData.registrationEnd}
                  onChange={handleChange}
                  className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                  disabled={isSubmitting}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor="submission-deadline" className="text-xs font-semibold uppercase tracking-wider text-slate-300 font-mono">Submission Deadline</label>
                <input
                  id="submission-deadline"
                  type="datetime-local"
                  name="submissionDeadline"
                  value={formData.submissionDeadline}
                  onChange={handleChange}
                  className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="max-participants" className="text-xs font-semibold uppercase tracking-wider text-slate-300">Max Participant Slots</label>
                <div className="relative">
                  <Users className="absolute left-3.5 top-3.5 h-4.5 w-4.5 text-slate-500" aria-hidden="true" />
                  <input
                    id="max-participants"
                    type="number"
                    name="maxParticipants"
                    value={formData.maxParticipants}
                    onChange={handleChange}
                    placeholder="e.g. 150"
                    min="1"
                    className="w-full rounded-xl bg-slate-900/50 border border-white/10 pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                    disabled={isSubmitting}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 3: Event Settings & Participation */}
          <div className="space-y-4 pt-4">
            <h3 className="text-lg font-bold text-primary pb-2 border-b border-white/5 flex items-center gap-2">
              <Settings className="h-5 w-5" />
              <span>3. Event Configuration</span>
            </h3>
            
            <div className="space-y-1">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-300">Event Visibility</label>
              <select
                name="visibility"
                value={formData.visibility}
                onChange={handleChange}
                className="w-full rounded-xl bg-slate-900/50 border border-white/10 px-4 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                disabled={isSubmitting}
              >
                <option value="public">Public (Visible to everyone on the landing page)</option>
                <option value="private">Private (Accessible only via direct event link)</option>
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
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Min Team Members</label>
                  <input
                    type="number"
                    name="minTeamSize"
                    value={formData.minTeamSize}
                    onChange={handleChange}
                    min="2"
                    className="w-full rounded-lg bg-slate-900 border border-white/10 px-3 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-primary"
                    disabled={isSubmitting}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Max Team Members</label>
                  <input
                    type="number"
                    name="maxTeamSize"
                    value={formData.maxTeamSize}
                    onChange={handleChange}
                    min="2"
                    className="w-full rounded-lg bg-slate-900 border border-white/10 px-3 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-primary"
                    disabled={isSubmitting}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Submit button */}
          <button
            type="submit"
            className="w-full btn-primary font-bold py-3.5 transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed mt-4"
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <div className="flex items-center justify-center gap-2">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                <span>Publishing workspace...</span>
              </div>
            ) : (
              "Create Event Workspace"
            )}
          </button>
        </form>
      </div>
    </div>
  );
};

export default EventCreate;
