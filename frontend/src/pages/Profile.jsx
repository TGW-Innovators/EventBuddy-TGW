import React, { useState, useEffect, useContext } from "react";
import { Link } from "react-router-dom";
import Navbar from "../components/layout/Navbar";
import { AuthContext } from "../context/AuthContext";
import api from "../services/api";
import { profileFormValues } from "./profileEditing";
import { toast } from "react-hot-toast";
import {
  User, Mail, Phone, Shield, Edit2, Save, X, Calendar,
  Award, FolderOpen, RefreshCw, FileText, CheckCircle2, ChevronRight,
  MapPin, GraduationCap, Building2, Globe, Github, Linkedin, ExternalLink,
  Sparkles, CheckCircle, AlertCircle, Plus, Trash2, Users, Trophy, Camera
} from "lucide-react";

const POPULAR_SKILLS = [
  "React", "Node.js", "Python", "TypeScript", "TailwindCSS", "Next.js",
  "MongoDB", "PostgreSQL", "Docker", "AWS", "Machine Learning", "GraphQL", "Solidity"
];

const Profile = () => {
  const { user, updateProfile, fetchCurrentUser } = useContext(AuthContext);
  const [isEditing, setIsEditing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Form fields
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [avatar, setAvatar] = useState("");
  const [bio, setBio] = useState("");
  
  // Participant academic
  const [degree, setDegree] = useState("");
  const [branch, setBranch] = useState("");
  const [college, setCollege] = useState("");
  const [yearOfStudy, setYearOfStudy] = useState("");
  const [graduationYear, setGraduationYear] = useState("");
  const [cgpa, setCgpa] = useState("");

  // Organizer details
  const [organizationName, setOrganizationName] = useState("");
  const [organizationType, setOrganizationType] = useState("");
  const [designation, setDesignation] = useState("");
  const [organizationWebsite, setOrganizationWebsite] = useState("");

  // Skills & links
  const [skills, setSkills] = useState([]);
  const [newSkill, setNewSkill] = useState("");
  const [domainInterests, setDomainInterests] = useState([]);
  const [newDomain, setNewDomain] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [githubUrl, setGithubUrl] = useState("");
  const [portfolioUrl, setPortfolioUrl] = useState("");
  const [city, setCity] = useState("");
  const [stateName, setStateName] = useState("");
  const [country, setCountry] = useState("");

  // History states
  const [registrations, setRegistrations] = useState([]);
  const [submissions, setSubmissions] = useState([]);
  const [createdEvents, setCreatedEvents] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(true);

  const applyProfileValues = () => {
    const values = profileFormValues(user);
    setName(values.name);
    setPhone(values.phone);
    setAvatar(values.avatar);
    setBio(values.bio);
    setDegree(values.degree);
    setBranch(values.branch);
    setCollege(values.college);
    setYearOfStudy(values.yearOfStudy);
    setGraduationYear(values.graduationYear);
    setCgpa(values.cgpa);
    setOrganizationName(values.organizationName);
    setOrganizationType(values.organizationType);
    setDesignation(values.designation);
    setOrganizationWebsite(values.organizationWebsite);
    setSkills(values.skills);
    setDomainInterests(values.domainInterests);
    setLinkedinUrl(values.linkedinUrl);
    setGithubUrl(values.githubUrl);
    setPortfolioUrl(values.portfolioUrl);
    setCity(values.city);
    setStateName(values.stateName);
    setCountry(values.country);
  };

  const handleCancel = () => {
    applyProfileValues();
    setNewSkill("");
    setNewDomain("");
    setIsEditing(false);
  };

  useEffect(() => {
    if (user) {
      applyProfileValues();
      fetchHistory();
    }
  }, [user]);

  const fetchHistory = async () => {
    setLoadingHistory(true);
    try {
      if (user.role === "participant") {
        const [regsRes, subsRes] = await Promise.allSettled([
          api.get("/registrations/my-registrations"),
          api.get("/submissions/my-submissions")
        ]);
        if (regsRes.status === "fulfilled") setRegistrations(regsRes.value.data.registrations || []);
        if (subsRes.status === "fulfilled") setSubmissions(subsRes.value.data.submissions || []);
      } else if (user.role === "organizer" || user.role === "admin") {
        const eventsRes = await api.get("/events/organizer");
        setCreatedEvents(eventsRes.data.events || []);
      }
    } catch (err) {
      console.error("Failed to load user history", err);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleAddSkill = (e) => {
    e?.preventDefault();
    const s = newSkill.trim();
    if (s && !skills.includes(s)) {
      setSkills([...skills, s]);
      setNewSkill("");
    }
  };

  const handleRemoveSkill = (skillToRemove) => {
    setSkills(skills.filter(s => s !== skillToRemove));
  };

  const handleAddDomain = (e) => {
    e?.preventDefault();
    const d = newDomain.trim();
    if (d && !domainInterests.includes(d)) {
      setDomainInterests([...domainInterests, d]);
      setNewDomain("");
    }
  };

  const handleRemoveDomain = (domainToRemove) => {
    setDomainInterests(domainInterests.filter(d => d !== domainToRemove));
  };

  const handleAvatarChange = (e) => {
    const file = e.target.files?.[0];
    // Allow selecting the same file again after a cancel.
    e.target.value = "";
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      toast.error("Profile photo size must be under 5MB.");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      // Preview only. The avatar is persisted by handleSave, so Cancel can
      // still restore the previously saved avatar with no update request.
      setAvatar(reader.result);
      setIsEditing(true);
    };
    reader.onerror = () => {
      toast.error("Failed to read profile photo.");
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error("Full Name is required.");
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        name, phone, avatar, bio,
        degree, branch, college, yearOfStudy, graduationYear, cgpa,
        organizationName, organizationType, designation, organizationWebsite,
        skills, domainInterests,
        linkedinUrl, githubUrl, portfolioUrl,
        city, state: stateName, country
      };

      const res = await api.put("/auth/profile", payload);
      if (res.data?.success) {
        toast.success("Profile successfully updated!");
        setIsEditing(false);
        if (fetchCurrentUser) fetchCurrentUser();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save profile changes.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Checklist of pending items
  const completionPercent = user?.profileCompletionPercentage || 65;
  const pendingItems = [
    !avatar && { text: "Upload profile avatar photo", reward: "+15%" },
    !bio && { text: "Write a short personal bio", reward: "+15%" },
    (!skills || skills.length === 0) && { text: "Add at least 3 technical skills", reward: "+15%" },
    !githubUrl && { text: "Connect your GitHub profile", reward: "+10%" },
    !linkedinUrl && { text: "Link your LinkedIn profile", reward: "+10%" },
    user?.role === "participant" && !college && { text: "Add your university/college", reward: "+15%" },
  ].filter(Boolean);

  return (
    <div className="min-h-screen bg-dashboard text-slate-100 relative selection:bg-primary/30">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-24 pb-16 relative z-10">
        
        {/* Profile Header Card */}
        <div className="glass-card border border-white/10 rounded-3xl p-6 sm:p-8 mb-8 relative overflow-hidden bg-gradient-to-r from-slate-900/90 via-slate-900/50 to-primary/10">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
            
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5 text-center sm:text-left">
              {/* Avatar with glow and photo upload */}
              <div className="relative group">
                <div className="w-24 h-24 rounded-2xl overflow-hidden bg-slate-800 border-2 border-primary shadow-xl shadow-primary/20 flex items-center justify-center">
                  {avatar ? (
                    <img src={avatar} alt={name} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-3xl font-black text-primary">
                      {name?.slice(0, 2).toUpperCase() || "EB"}
                    </span>
                  )}
                </div>
                <label className="absolute inset-0 bg-black/60 rounded-2xl opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center cursor-pointer transition-opacity text-white text-[10px] font-bold gap-1 shadow-inner">
                  <Camera className="h-5 w-5 text-primary" />
                  <span>Upload</span>
                  <input type="file" accept="image/*" onChange={handleAvatarChange} className="hidden" />
                </label>
              </div>

              {/* Title & Info */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <h1 className="text-2xl sm:text-3xl font-black text-white">{name}</h1>
                  <span className="text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded-full bg-primary/20 text-primary border border-primary/30">
                    {user?.role}
                  </span>
                  {user?.isVerified && (
                    <span className="text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3" /> Verified
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-400 font-mono">{user?.email}</p>

                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 text-xs text-slate-400 pt-1">
                  {(college || organizationName) && (
                    <span className="flex items-center gap-1 text-slate-300">
                      {user?.role === "participant" ? <GraduationCap className="h-3.5 w-3.5 text-secondary" /> : <Building2 className="h-3.5 w-3.5 text-primary" />}
                      <span>{college || organizationName}</span>
                    </span>
                  )}
                  {city && (
                    <span className="flex items-center gap-1 text-slate-400">
                      <MapPin className="h-3.5 w-3.5 text-slate-500" />
                      <span>{city}{stateName ? `, ${stateName}` : ""}{country ? `, ${country}` : ""}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Edit / Save Button */}
            <div className="w-full sm:w-auto flex items-center justify-center sm:justify-end gap-3">
              {isEditing ? (
                <>
                  <button
                    onClick={handleCancel}
                    className="px-4 py-2.5 rounded-xl border border-white/10 hover:bg-white/5 text-xs font-bold uppercase transition-all"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSave}
                    disabled={isSubmitting}
                    className="btn-primary px-5 py-2.5 text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-primary/20"
                  >
                    <Save className="h-4 w-4" />
                    <span>{isSubmitting ? "Saving..." : "Save Profile"}</span>
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setIsEditing(true)}
                  className="w-full sm:w-auto btn-primary px-5 py-2.5 text-xs font-bold flex items-center justify-center gap-1.5 shadow-lg shadow-primary/20"
                >
                  <Edit2 className="h-4 w-4" />
                  <span>Edit Profile</span>
                </button>
              )}
            </div>

          </div>
        </div>

        {/* 2-Column Grid for Details */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          
          {/* LEFT COLUMN: Profile Data & History (8 cols) */}
          <div className="lg:col-span-8 space-y-8">
            
            {/* About / Bio Section */}
            <div className="glass-card border border-white/10 rounded-2xl p-6 space-y-3">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                <FileText className="h-4 w-4 text-primary" />
                <span>About & Bio</span>
              </h3>
              {isEditing ? (
                <textarea
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Share a brief overview of your background, experience, and what you love building..."
                  className="w-full bg-slate-950 border border-white/10 rounded-xl p-3 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-primary"
                />
              ) : (
                <p className="text-xs text-slate-300 leading-relaxed">
                  {bio || <span className="text-slate-500 italic">No biography added yet. Click 'Edit Profile' to add one.</span>}
                </p>
              )}
            </div>

            {/* Academic or Organization Details */}
            <div className="glass-card border border-white/10 rounded-2xl p-6 space-y-4">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                {user?.role === "participant" ? <GraduationCap className="h-4 w-4 text-secondary" /> : <Building2 className="h-4 w-4 text-primary" />}
                <span>{user?.role === "participant" ? "Academic Details" : "Organization Details"}</span>
              </h3>

              {user?.role === "participant" ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">College / University</label>
                    {isEditing ? (
                      <input
                        type="text"
                        value={college}
                        onChange={(e) => setCollege(e.target.value)}
                        placeholder="e.g. Stanford University"
                        className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                      />
                    ) : (
                      <p className="font-semibold text-white mt-1">{college || "Not specified"}</p>
                    )}
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Degree & Branch</label>
                    {isEditing ? (
                      <div className="grid grid-cols-2 gap-2 mt-1">
                        <input
                          type="text"
                          value={degree}
                          onChange={(e) => setDegree(e.target.value)}
                          placeholder="B.Tech"
                          className="bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                        />
                        <input
                          type="text"
                          value={branch}
                          onChange={(e) => setBranch(e.target.value)}
                          placeholder="Computer Science"
                          className="bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                        />
                      </div>
                    ) : (
                      <p className="font-semibold text-white mt-1">
                        {[degree, branch].filter(Boolean).join(" in ") || "Not specified"}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Study Year & Grad Year</label>
                    {isEditing ? (
                      <div className="grid grid-cols-2 gap-2 mt-1">
                        <input
                          type="text"
                          value={yearOfStudy}
                          onChange={(e) => setYearOfStudy(e.target.value)}
                          placeholder="3rd Year"
                          className="bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                        />
                        <input
                          type="text"
                          value={graduationYear}
                          onChange={(e) => setGraduationYear(e.target.value)}
                          placeholder="2026"
                          className="bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                        />
                      </div>
                    ) : (
                      <p className="font-semibold text-white mt-1">
                        {[yearOfStudy, graduationYear ? `Class of ${graduationYear}` : null].filter(Boolean).join(" • ") || "Not specified"}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">CGPA / Percentage</label>
                    {isEditing ? (
                      <input
                        type="text"
                        value={cgpa}
                        onChange={(e) => setCgpa(e.target.value)}
                        placeholder="8.8 / 10.0"
                        className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                      />
                    ) : (
                      <p className="font-semibold text-white mt-1">{cgpa || "Not specified"}</p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Company Name</label>
                    {isEditing ? (
                      <input
                        type="text"
                        value={organizationName}
                        onChange={(e) => setOrganizationName(e.target.value)}
                        placeholder="Organization Name"
                        className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                      />
                    ) : (
                      <p className="font-semibold text-white mt-1">{organizationName || "Not specified"}</p>
                    )}
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Designation / Role</label>
                    {isEditing ? (
                      <input
                        type="text"
                        value={designation}
                        onChange={(e) => setDesignation(e.target.value)}
                        placeholder="e.g. Lead Organizer"
                        className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2.5 text-xs text-white"
                      />
                    ) : (
                      <p className="font-semibold text-white mt-1">{designation || "Not specified"}</p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Skills & Domain Interests */}
            <div className="glass-card border border-white/10 rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-amber-400" />
                  <span>Skills & Domain Tags</span>
                </h3>
              </div>

              {/* Skills Tag Cloud */}
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {skills.length === 0 ? (
                    <span className="text-xs text-slate-500 italic">No skills added yet.</span>
                  ) : (
                    skills.map((skill) => (
                      <span
                        key={skill}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-xl bg-primary/10 border border-primary/20 text-primary text-xs font-bold"
                      >
                        {skill}
                        {isEditing && (
                          <button
                            type="button"
                            onClick={() => handleRemoveSkill(skill)}
                            className="text-primary hover:text-red-400 p-0.5"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    ))
                  )}
                </div>

                {isEditing && (
                  <div className="flex gap-2 pt-2">
                    <input
                      type="text"
                      value={newSkill}
                      onChange={(e) => setNewSkill(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddSkill())}
                      placeholder="Type skill & press Enter (e.g. Python, Docker)"
                      className="flex-1 bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleAddSkill}
                      className="px-4 py-2 bg-primary/20 border border-primary/30 text-primary rounded-xl text-xs font-bold hover:bg-primary hover:text-white transition-all"
                    >
                      Add
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Event Participation History Timeline */}
            <div className="glass-card border border-white/10 rounded-2xl p-6 space-y-4">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                <Trophy className="h-4 w-4 text-emerald-400" />
                <span>Event Participation History</span>
              </h3>

              {loadingHistory ? (
                <div className="flex justify-center py-6">
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                </div>
              ) : registrations.length === 0 ? (
                <p className="text-xs text-slate-500 italic py-2">No event records found in participation history.</p>
              ) : (
                <div className="relative border-l-2 border-white/10 ml-3 space-y-4 pl-4">
                  {registrations.map((reg) => (
                    <div key={reg._id} className="relative group">
                      <div className="absolute -left-[23px] top-1.5 w-3 h-3 rounded-full bg-secondary ring-4 ring-slate-900" />
                      <div className="bg-slate-950/40 border border-white/5 rounded-xl p-3 hover:border-white/20 transition-all">
                        <div className="flex justify-between items-start gap-2">
                          <Link to={`/events/${reg.event?._id}`} className="text-xs font-bold text-white hover:text-secondary">
                            {reg.event?.title}
                          </Link>
                          <span className="text-[9px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/20">
                            {reg.status}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-500 font-mono mt-1">
                          Format: {reg.registrationType === "solo" ? "Solo Competitor" : `Team (${reg.teamName || "Cohort"})`}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>

          {/* RIGHT COLUMN: Profile Completion & Links (4 cols) */}
          <div className="lg:col-span-4 space-y-6">
            
            {/* Profile Completion Card */}
            <div className="glass-card border border-primary/30 rounded-2xl p-5 space-y-4 bg-gradient-to-br from-primary/10 to-slate-900">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black uppercase tracking-wider text-white flex items-center gap-1.5">
                  <Award className="h-4 w-4 text-primary" />
                  <span>Profile Strength</span>
                </h4>
                <span className="text-sm font-black text-primary font-mono">{completionPercent}%</span>
              </div>

              {/* Progress Bar */}
              <div className="w-full bg-slate-950 rounded-full h-2 overflow-hidden border border-white/10">
                <div
                  className="bg-gradient-to-r from-primary to-secondary h-full rounded-full transition-all duration-500"
                  style={{ width: `${completionPercent}%` }}
                />
              </div>

              {/* Pending Checklist */}
              {pendingItems.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-white/5">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Complete these to reach 100%:</span>
                  <div className="space-y-1.5 text-xs">
                    {pendingItems.map((item, idx) => (
                      <div key={idx} className="flex items-center justify-between text-[11px] text-slate-300 bg-slate-950/40 p-2 rounded-lg border border-white/5">
                        <span className="truncate pr-2">{item.text}</span>
                        <span className="text-[10px] font-bold text-emerald-400 shrink-0 font-mono">{item.reward}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Professional Links */}
            <div className="glass-card border border-white/10 rounded-2xl p-5 space-y-3">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Globe className="h-4 w-4 text-secondary" />
                <span>Professional Links</span>
              </h4>

              <div className="space-y-2.5 text-xs">
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                    <Github className="h-3 w-3" /> GitHub
                  </label>
                  {isEditing ? (
                    <input
                      type="url"
                      value={githubUrl}
                      onChange={(e) => setGithubUrl(e.target.value)}
                      placeholder="https://github.com/username"
                      className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2 text-xs text-white"
                    />
                  ) : githubUrl ? (
                    <a href={githubUrl} target="_blank" rel="noreferrer" className="text-secondary hover:underline flex items-center gap-1 mt-1 truncate">
                      {githubUrl} <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  ) : (
                    <p className="text-slate-500 italic mt-1">Not linked</p>
                  )}
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                    <Linkedin className="h-3 w-3" /> LinkedIn
                  </label>
                  {isEditing ? (
                    <input
                      type="url"
                      value={linkedinUrl}
                      onChange={(e) => setLinkedinUrl(e.target.value)}
                      placeholder="https://linkedin.com/in/username"
                      className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2 text-xs text-white"
                    />
                  ) : linkedinUrl ? (
                    <a href={linkedinUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline flex items-center gap-1 mt-1 truncate">
                      {linkedinUrl} <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  ) : (
                    <p className="text-slate-500 italic mt-1">Not linked</p>
                  )}
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                    <Globe className="h-3 w-3" /> Portfolio Website
                  </label>
                  {isEditing ? (
                    <input
                      type="url"
                      value={portfolioUrl}
                      onChange={(e) => setPortfolioUrl(e.target.value)}
                      placeholder="https://yourportfolio.dev"
                      className="w-full mt-1 bg-slate-950 border border-white/10 rounded-xl p-2 text-xs text-white"
                    />
                  ) : portfolioUrl ? (
                    <a href={portfolioUrl} target="_blank" rel="noreferrer" className="text-emerald-400 hover:underline flex items-center gap-1 mt-1 truncate">
                      {portfolioUrl} <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  ) : (
                    <p className="text-slate-500 italic mt-1">Not linked</p>
                  )}
                </div>
              </div>
            </div>

          </div>

        </div>

      </main>
    </div>
  );
};

export default Profile;
