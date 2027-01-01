import React, { useState, useEffect, useContext, useRef } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import api from "../services/api";
import { canManageEvent } from "../utils/eventPermissions";
import { getRegistrationClosedReason } from "../utils/registrationEligibility.js";
import { getSubmissionClosedReason } from "../utils/submissionEligibility.js";
import { loadEventDetails } from "../services/eventService";
import { AuthContext } from "../context/AuthContext";
import { toast } from "react-hot-toast";
import {
  Calendar, MapPin, Link as LinkIcon, Users, ArrowLeft, Tag,
  Info, ArrowRight, CheckCircle, ShieldAlert, Award, Inbox, Clock,
  X, Plus, Trash2, Users2, User, Download
} from "lucide-react";
import AnnouncementsFeed from '../components/features/AnnouncementsFeed';
import RoundManager from '../components/features/RoundManager';
import JudgePanel from '../components/features/JudgePanel';
import DualLiveTimer from '../components/live/DualLiveTimer';
import { selectActiveRound, getNoActiveRoundState } from '../utils/activeRound';
import { EMPTY_WAITLIST, loadNextWaitlistPage, WAITLIST_PAGE_SIZE } from '../utils/waitlistPages';
import LiveAnnouncementBanner from '../components/live/LiveAnnouncementBanner';
import TeamMonitoringDrawer from '../components/live/TeamMonitoringDrawer';
import CommunityChat from '../components/community/CommunityChat';
import { getSocket } from '../services/socket';
import { downloadEventCalendar } from '../utils/calendarExport';

const EventDetail = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user, isAuthenticated } = useContext(AuthContext);

  // States
  const [event, setEvent] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [tracksStatus, setTracksStatus] = useState("loading");
  const [rounds, setRounds] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRegistered, setIsRegistered] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [isWaitlisted, setIsWaitlisted] = useState(false);
  const [waitlist, setWaitlist] = useState(EMPTY_WAITLIST);
  const [waitlistLoading, setWaitlistLoading] = useState(false);
  const [waitlistError, setWaitlistError] = useState(false);
  const waitlistRequestRef = useRef(null);
  const [checkingRegistration, setCheckingRegistration] = useState(false);
  const [showTeamDrawer, setShowTeamDrawer] = useState(false);
  const [socket, setSocket] = useState(null);
  
  // Registration Modal States
  const [showRegModal, setShowRegModal] = useState(false);
  const [regType, setRegType] = useState(""); // "solo" | "team" | ""
  const [teamName, setTeamName] = useState("");
  const [teammates, setTeammates] = useState([]);
  const [memberName, setMemberName] = useState("");
  const [memberEmail, setMemberEmail] = useState("");
  const [registering, setRegistering] = useState(false);

  // Check registration status if user is logged in
  const checkRegistration = async () => {
    if (!id || id === "undefined") return;

    if (isAuthenticated && user?.role === "participant") {
      try {
        setCheckingRegistration(true);
        const res = await api.get(`/registrations/check/${id}`);
        if (res.data && res.data.success) {
          setIsRegistered(res.data.isRegistered);
          setIsPending(res.data.isPending);
          setIsWaitlisted(res.data.isWaitlisted);
        }
      } catch (err) {
        console.error("Error checking registration status", err);
      } finally {
        setCheckingRegistration(false);
      }
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    setEvent(null);
    setIsLoading(true);
    setTracks([]);
    setTracksStatus("loading");

    loadEventDetails(id, {
      signal: controller.signal,
      onEvent: (loadedEvent) => {
        setEvent(loadedEvent);
        setIsLoading(false);
      },
      onEventError: (error) => {
        toast.error(error.response?.data?.message || error.message || "Failed to fetch event details.");
        navigate("/");
      },
      onTracks: (loadedTracks) => {
        setTracks(loadedTracks);
        setTracksStatus("ready");
      },
      onTracksError: () => setTracksStatus("error"),
    });

    return () => controller.abort();
  }, [id, navigate]);

  useEffect(() => {
    checkRegistration();
  }, [id, isAuthenticated, user]);

  const loadWaitlist = async (loaded) => {
    waitlistRequestRef.current?.abort();
    const controller = new AbortController();
    waitlistRequestRef.current = controller;
    setWaitlistLoading(true);
    setWaitlistError(false);

    try {
      setWaitlist(await loadNextWaitlistPage(api, id, loaded, controller.signal));
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Failed to load event waitlist:", error);
      setWaitlistError(true);
    } finally {
      if (!controller.signal.aborted) setWaitlistLoading(false);
    }
  };

  const organizerId = event?.organizer?._id || event?.organizer;
  const canViewWaitlist = Boolean(event && isAuthenticated) && (
    user?.role === "admin" ||
    (user?.role === "organizer" && String(organizerId) === String(user?.id))
  );

  useEffect(() => {
    setWaitlist(EMPTY_WAITLIST);
    if (!canViewWaitlist) return;

    loadWaitlist(EMPTY_WAITLIST);
    return () => waitlistRequestRef.current?.abort();
  }, [id, canViewWaitlist]);

  // Socket connection & Round fetching for Live Timer
  useEffect(() => {
    if (!id || id === "undefined") return;
    const s = getSocket();
    setSocket(s);
    let revision = 0;
    const refreshRounds = async () => {
      const request = ++revision;
      try {
        const res = await api.get(`/rounds/event/${id}`);
        if (request === revision && res.data?.success) setRounds(res.data.rounds || []);
      } catch {
        if (request === revision) setRounds([]);
      }
    };
    const joinEventRoom = () => {
      s.emit("join_event", id);
      refreshRounds();
    };
    const onRoundsUpdated = (data) => {
      if (data?.eventId === id) refreshRounds();
    };
    s.on("connect", joinEventRoom);
    s.on("rounds_updated", onRoundsUpdated);
    joinEventRoom();

    return () => {
      revision++;
      s.off("rounds_updated", onRoundsUpdated);
      s.off("connect", joinEventRoom);
      s.emit("leave_event", id);
    };
  }, [id, isAuthenticated]);

  const formatDate = (dateStr) => {
    if (!dateStr) return "N/A";
    const date = new Date(dateStr);
    return date.toLocaleDateString("en-US", {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  };

  const handleDownloadCalendar = () => {
    try {
      downloadEventCalendar({ event, rounds });
      toast.success("Calendar file downloaded.");
    } catch (error) {
      console.error("Failed to download event calendar:", error);
      toast.error("Unable to download the calendar file.");
    }
  };


  // Open Modal logic
  const handleOpenRegistration = () => {
    const reason = getRegistrationClosedReason(event);
    if (reason) { toast.error(reason); return; }
    if (!isAuthenticated) {
      navigate(`/login?redirect=/events/${id}`);
      return;
    }

    if (user?.role !== "participant") {
      toast.error("Only participant accounts can register for challenge cohorts.");
      return;
    }

    // Determine default choice if only one is allowed
    if (event.allowSolo && !event.allowTeam) {
      setRegType("solo");
    } else if (!event.allowSolo && event.allowTeam) {
      setRegType("team");
    } else {
      setRegType("");
    }

    // Reset fields
    setTeamName("");
    setTeammates([]);
    setMemberName("");
    setMemberEmail("");
    setShowRegModal(true);
  };

  const handleAddTeammate = (e) => {
    e.preventDefault();
    if (!memberName.trim() || !memberEmail.trim()) {
      toast.error("Please fill in both name and email of your teammate.");
      return;
    }

    if (!/\S+@\S+\.\S+/.test(memberEmail)) {
      toast.error("Please enter a valid email address.");
      return;
    }

    if (memberEmail.toLowerCase() === user.email.toLowerCase()) {
      toast.error("You cannot invite yourself to your own team.");
      return;
    }

    if (teammates.some(t => t.email.toLowerCase() === memberEmail.toLowerCase())) {
      toast.error("This teammate has already been added.");
      return;
    }

    // Check Max team size constraint (leader + teammates)
    const currentSize = teammates.length + 1;
    if (currentSize >= event.maxTeamSize) {
      toast.error(`Maximum team limit of ${event.maxTeamSize} members reached.`);
      return;
    }

    setTeammates([...teammates, { name: memberName.trim(), email: memberEmail.trim().toLowerCase() }]);
    setMemberName("");
    setMemberEmail("");
  };

  const handleRemoveTeammate = (idx) => {
    setTeammates(teammates.filter((_, i) => i !== idx));
  };

  const handleRegisterEvent = async () => {
    const reason = getRegistrationClosedReason(event);
    if (reason) { toast.error(reason); return; }
    if (!isAuthenticated) {
      navigate(`/login?redirect=/events/${id}`);
      return;
    }
    // Validate inputs
    if (regType === "team") {
      if (!teamName.trim()) {
        toast.error("Team name is required.");
        return;
      }
      
      const totalTeamSize = teammates.length + 1;
      if (totalTeamSize < event.minTeamSize) {
        toast.error(`Your team size must be at least ${event.minTeamSize} members. Add at least ${event.minTeamSize - 1} teammates.`);
        return;
      }
    }

    try {
      setRegistering(true);
      const payload = {
        registrationType: regType,
        teamName: regType === "team" ? teamName.trim() : undefined,
        teamMembers: regType === "team" ? teammates : undefined
      };

      const res = await api.post(`/registrations/event/${id}`, payload);
      if (res.data && res.data.success) {
        toast.success(res.data.message || "Registration complete!");
        setShowRegModal(false);
        checkRegistration();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Registration failed.");
    } finally {
      setRegistering(false);
    }
  };

  if (isLoading || !event) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  const registrationClosedReason = getRegistrationClosedReason(event);
  const regOpen = registrationClosedReason === null;
  const submissionClosedReason = getSubmissionClosedReason(event);
  const isOrganizer = user && event && String(event.organizer?._id) === String(user?.id);
  const canManageWaitlist = Boolean(user && event && (user.role === "admin" || isOrganizer));

  return (
    <div className="min-h-screen bg-dashboard text-white relative overflow-hidden py-12 px-4">
      {/* Background glow overlay */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-primary/5 rounded-full blur-[120px] pointer-events-none" />

      <div className="max-w-4xl mx-auto relative z-10 space-y-8">
        
        {/* Back navigation */}
        <div className="flex items-center justify-between">
          <button
            onClick={() => navigate("/")}
            className="flex items-center gap-1.5 text-slate-400 hover:text-white text-sm font-semibold transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Home</span>
          </button>

          {isOrganizer && (
            <button
              onClick={() => setShowTeamDrawer(true)}
              className="px-4 py-2 bg-secondary/15 hover:bg-secondary/25 border border-secondary/30 text-secondary text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all shadow-sm"
            >
              <Users className="h-4 w-4" />
              <span>Live Team Monitoring</span>
            </button>
          )}
        </div>

        {/* Live Announcement Banner / Push Broadcasts */}
        <LiveAnnouncementBanner eventId={id} isOrganizer={isOrganizer} socket={socket} />

        {/* Dual Synchronized Live Timer */}
        <DualLiveTimer
          event={event}
          activeRound={selectActiveRound(rounds)}
          noActiveRoundState={getNoActiveRoundState(rounds)}
          isOrganizer={isOrganizer}
          socket={socket}
        />

        {/* Main Details glass card */}
        <div className="glass-card glow-primary p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row justify-between items-start gap-4">
            <div>
              <span className="text-[10px] uppercase tracking-wider bg-primary/20 text-primary border border-primary/30 px-3 py-1 rounded-full font-bold">
                {event.category}
              </span>
              <h1 className="text-3xl sm:text-4xl font-extrabold mt-3 tracking-tight">{event.title}</h1>
              <p className="text-slate-400 mt-2 text-sm">
                Organized by <span className="font-semibold text-slate-200">{event.organizer?.name}</span>
              </p>
            </div>
            
            <div className="flex flex-col items-end gap-2 text-right w-full sm:w-auto shrink-0">
              <span className={`text-[10px] uppercase tracking-wider font-bold px-3 py-1 rounded-full ${
                event.status === "published"
                  ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                  : "bg-slate-500/20 text-slate-400 border border-slate-500/30"
              }`}>
                {event.status}
              </span>
              <button
                type="button"
                onClick={handleDownloadCalendar}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-primary/30 bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold transition-all"
              >
                <Download className="h-4 w-4" />
                <span>Download calendar</span>
              </button>
            </div>
          </div>

          <div className="space-y-4">
            <h3 className="text-lg font-bold text-primary pb-2 border-b border-white/5">Event Overview & Guidelines</h3>
            <p className="text-slate-300 leading-relaxed text-sm whitespace-pre-wrap">{event.description}</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-6 border-t border-white/5">
            {/* Specifications */}
            <div className="space-y-4">
              <h4 className="text-sm font-bold uppercase tracking-wider text-slate-400">Specifications</h4>
              
              <div className="space-y-3.5 text-sm">
                <div className="flex items-center gap-3 text-slate-300">
                  <Calendar className="h-5 w-5 text-primary shrink-0" />
                  <div>
                    <p className="text-xs text-slate-500">Timeline</p>
                    <p className="font-medium text-xs text-slate-200">
                      {formatDate(event.eventStart)} to {formatDate(event.eventEnd)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 text-slate-300">
                  <MapPin className="h-5 w-5 text-primary shrink-0" />
                  <div>
                    <p className="text-xs text-slate-500">Location Format ({event.eventType})</p>
                    <p className="font-medium text-slate-200">{event.location || "Online Virtual Challenge"}</p>
                  </div>
                </div>

                {event.virtualLink && (
                  <div className="flex items-center gap-3 text-slate-300">
                    <LinkIcon className="h-5 w-5 text-primary shrink-0" />
                    <div>
                      <p className="text-xs text-slate-500">Virtual Link</p>
                      <a href={event.virtualLink} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline font-medium break-all text-xs">
                        {event.virtualLink}
                      </a>
                    </div>
                  </div>
                )}

                {event.maxParticipants && (
                  <div className="flex items-center gap-3 text-slate-300">
                    <Users className="h-5 w-5 text-primary shrink-0" />
                    <div>
                      <p className="text-xs text-slate-500">Participant Capacity</p>
                      <p className="font-medium text-slate-200">Limited to {event.maxParticipants} entries</p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Important Deadlines & Formats */}
            <div className="space-y-4">
              <h4 className="text-sm font-bold uppercase tracking-wider text-slate-400">Timeline & Rules</h4>
              
              <div className="space-y-3.5 text-sm">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-slate-500 shrink-0" />
                  <div>
                    <p className="text-xs text-slate-500">Registration Window</p>
                    <p className="font-medium text-slate-300 text-xs">
                      {event.registrationStart ? formatDate(event.registrationStart) : "Immediate"} to {event.registrationEnd ? formatDate(event.registrationEnd) : "TBD"}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-accent shrink-0" />
                  <div>
                    <p className="text-xs text-slate-500">Project Submission Deadline</p>
                    <p className="font-semibold text-accent text-xs">
                      {event.submissionDeadline ? formatDate(event.submissionDeadline) : "No deadline constraints"}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Users2 className="h-4 w-4 text-secondary shrink-0" />
                  <div>
                    <p className="text-xs text-slate-500">Participation Format Allowed</p>
                    <p className="font-semibold text-slate-300 text-xs">
                      {[event.allowSolo ? "Solo" : null, event.allowTeam ? `Team (Sizes ${event.minTeamSize}-${event.maxTeamSize})` : null].filter(Boolean).join(" or ")}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {canManageWaitlist && (
          <div className="glass-card p-6 sm:p-8 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-3">
              <div>
                <h3 className="text-lg font-bold text-violet-300">Event Waitlist</h3>
                <p className="text-xs text-slate-500 mt-1">
                  FIFO queue. Team entries are promoted only when every team seat fits.
                </p>
              </div>
              {waitlist.pages.length > 0 && (
                <span className="text-xs font-bold text-violet-200 bg-violet-500/10 border border-violet-500/20 px-3 py-1.5 rounded-lg">
                  {waitlist.totalCount} waiting
                </span>
              )}
            </div>

            {waitlistLoading && waitlist.pages.length === 0 ? (
              <p className="text-xs text-slate-500">Loading waitlist...</p>
            ) : waitlist.entries.length === 0 ? (
              !waitlistError && <p className="text-xs text-slate-500 italic">No participants are currently waitlisted.</p>
            ) : (
              <div className="space-y-2">
                {waitlist.entries.map((entry) => {
                  const participant = entry.participant || {};
                  const label =
                    entry.registrationType === "team"
                      ? (entry.teamName || "Team registration")
                      : (participant.name || participant.email || "Participant");
                  const detail =
                    entry.registrationType === "team"
                      ? (entry.teamMembers || []).map((member) => member.name).filter(Boolean).join(", ")
                      : participant.email;

                  return (
                    <div
                      key={entry._id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-white/5 bg-slate-950/40 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-200">
                          #{entry.queuePosition} · {label}
                        </p>
                        {detail && (
                          <p className="text-[10px] text-slate-500 mt-1 truncate">{detail}</p>
                        )}
                      </div>
                      <span className="text-[10px] text-violet-300 font-semibold whitespace-nowrap">
                        {entry.seatsRequired} {entry.seatsRequired === 1 ? "seat" : "seats"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {(waitlistError || waitlist.hasMore || waitlist.totalCount > WAITLIST_PAGE_SIZE) && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                <div className="space-y-1 text-xs text-center sm:text-left">
                  {waitlist.pages.length > 0 && (
                    <p role="status" className="text-slate-400">
                      Showing {waitlist.entries.length} of {waitlist.totalCount} waitlist entries
                    </p>
                  )}
                  {waitlistError && (
                    <p role="alert" className="text-amber-300">
                      Unable to load {waitlist.pages.length > 0 ? "more entries" : "the waitlist"} right now.
                    </p>
                  )}
                </div>
                {(waitlistError || waitlist.hasMore) && (
                  // aria-disabled instead of disabled, which would drop keyboard focus on every load
                  <button
                    type="button"
                    onClick={() => !waitlistLoading && loadWaitlist(waitlist)}
                    aria-disabled={waitlistLoading}
                    className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white transition-all aria-disabled:opacity-50"
                  >
                    {waitlistLoading ? "Loading..." : waitlistError ? "Try again" : "Load more waitlist entries"}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Challenge Tracks */}
        <div className="glass-card p-6 sm:p-8 space-y-4">
          <h3 className="text-lg font-bold text-secondary pb-2 border-b border-white/5 flex items-center gap-2">
            <Tag className="h-5 w-5" />
            <span>Challenge Tracks</span>
          </h3>

          {tracksStatus === "loading" ? (
            <p role="status" className="text-xs text-slate-400 py-4">Loading challenge tracks...</p>
          ) : tracksStatus === "error" ? (
            <p role="status" className="text-xs text-amber-300 py-4">Unable to load challenge tracks right now. The rest of the event details remain available.</p>
          ) : tracks.length === 0 ? (
            <p className="text-xs text-slate-500 italic py-4">No challenge tracks have been added to this workspace cohort yet.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {tracks.map((track) => (
                <div key={track._id} className="border border-white/10 bg-slate-900/30 rounded-2xl p-5 hover:border-white/20 transition-all duration-200">
                  <h4 className="font-bold text-slate-200 text-sm">{track.name}</h4>
                  {track.description && (
                    <p className="text-xs text-slate-400 mt-2 leading-relaxed">{track.description}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Dynamic Contextual CTA Banner */}
        <div className="flex flex-col sm:flex-row justify-between items-center bg-slate-900/50 border border-white/10 rounded-2xl p-6 gap-4">
          <div className="space-y-1 text-center sm:text-left">
            <h4 className="font-bold text-slate-200">Ready to participate?</h4>
            <p className="text-xs text-slate-400">
              Submit your project deliverables through our neural verification channels.
            </p>
          </div>

          <div>
            {checkingRegistration ? (
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-secondary border-t-transparent" />
            ) : !isAuthenticated ? (
              // Guest CTA
              regOpen ? <button
                onClick={handleOpenRegistration}
                className="btn-primary inline-flex items-center gap-1.5 text-xs py-2.5 px-4 uppercase tracking-wider font-bold shadow-md shadow-primary/20"
              >
                <span>Login to Register</span>
                <ArrowRight className="h-4 w-4" />
              </button> : <p className="text-sm text-slate-400">{registrationClosedReason}</p>
            ) : user.role === "participant" ? (
              isRegistered ? (
                // Registered participant -> can submit while the window is open
                <div className="flex flex-col sm:flex-row items-center gap-3">
                  <span className="text-[10px] font-bold uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                    <CheckCircle className="h-4 w-4" /> Confirmed
                  </span>
                  {submissionClosedReason ? (
                    <p className="text-sm text-slate-400">{submissionClosedReason}</p>
                  ) : (
                    <Link
                      to={`/participant/events/${event._id}/submit`}
                      className="btn-primary inline-flex items-center gap-1.5 text-xs py-2.5 px-4 uppercase tracking-wider font-bold"
                    >
                      <span>Submit Project</span>
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                  )}
                </div>
              ) : isWaitlisted ? (
                <div className="flex items-center gap-3">
                  <span className="text-[10px] font-bold uppercase tracking-wider bg-violet-500/10 text-violet-300 border border-violet-500/20 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                    <Clock className="h-4 w-4" /> Waitlisted
                  </span>
                  <span className="text-xs text-slate-400">
                    Your place is in the event queue. We will notify you if a seat becomes available.
                  </span>
                </div>
              ) : isPending ? (
                // Pending registration (team invites pending)
                <div className="flex items-center gap-3">
                  <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/20 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                    <Clock className="h-4 w-4 text-amber-400" /> Pending Teammates
                  </span>
                  <button
                    disabled
                    className="px-4 py-2.5 bg-slate-800 text-slate-500 rounded-xl text-xs font-bold uppercase cursor-not-allowed"
                  >
                    Awaiting Invites
                  </button>
                </div>
              ) : regOpen ? (
                // Participant not registered but window is open -> let them register
                <button
                  onClick={handleOpenRegistration}
                  className="px-5 py-2.5 bg-secondary hover:bg-secondary/90 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all duration-200 shadow-md shadow-secondary/15"
                >
                  Register for Event
                </button>
              ) : (
                // Participant not registered and window closed -> disabled
                <p className="text-sm text-slate-400">{registrationClosedReason}</p>
              )
            ) : (
              // Organizer/Admin -> Let them manage
              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-400 capitalize">{user.role} Account</span>
                {String(event.organizer?._id) === String(user?.id) && (
                  <Link
                    to={`/organizer/events/${event._id}/edit`}
                    className="btn-primary inline-flex items-center gap-1.5 text-xs py-2.5 px-4 uppercase tracking-wider font-bold"
                  >
                    <span>Manage Workspace</span>
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Rounds Section */}
        <div className="glass-card p-6 sm:p-8 space-y-4">
          <h3 className="text-lg font-bold text-secondary pb-2 border-b border-white/5 flex items-center gap-2">
            <Award className="h-5 w-5" />
            <span>Rounds</span>
          </h3>
          <RoundManager eventId={id} isOrganizer={canManageEvent(user, event)} />
        </div>

        {/* Announcements Section */}
        <div className="glass-card p-6 sm:p-8 space-y-4">
          <h3 className="text-lg font-bold text-secondary pb-2 border-b border-white/5 flex items-center gap-2">
            <Info className="h-5 w-5" />
            <span>Announcements</span>
          </h3>
          <AnnouncementsFeed eventId={id} isOrganizer={canManageEvent(user, event)} currentUser={user} socket={socket} />
        </div>

        {/* Native Event Community & Live Chat System */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-bold text-primary flex items-center gap-2">
              <Users className="h-5 w-5" />
              <span>Cohort Community & Live Chat</span>
            </h3>
            <span className="text-[10px] uppercase font-bold text-slate-400 bg-white/5 border border-white/10 px-2.5 py-1 rounded-full">
              4 Channels Active
            </span>
          </div>
          <CommunityChat eventId={id} isOrganizer={isOrganizer} />
        </div>

        {/* Judge Panel Section (Organizer only) */}
        {isOrganizer && (
          <div className="glass-card p-6 sm:p-8">
            <JudgePanel
              eventId={id}
              judges={event?.judges || []}
              isOrganizer={isOrganizer}
              onUpdate={(updatedJudges) => {
                setEvent(prev => ({ ...prev, judges: updatedJudges }));
              }}
            />
          </div>
        )}

      </div>

      {/* Registration Form Modal Overlay */}
      {showRegModal && (
        <div 
          onClick={() => setShowRegModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-300 overflow-y-auto"
        >
          <div 
            onClick={(e) => e.stopPropagation()}
            className="relative w-full sm:max-w-lg glass-card glow-secondary p-5 sm:p-8 border border-primary/30 bg-slate-900/95 space-y-6 animate-in zoom-in-95 duration-200 min-h-screen sm:min-h-0 sm:rounded-2xl flex flex-col justify-between sm:justify-start"
          >
            {/* Close */}
            <button
              onClick={() => setShowRegModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white p-2 hover:bg-white/5 rounded-xl transition-colors z-20"
              title="Close modal"
            >
              <X className="h-6 w-6 sm:h-5 sm:w-5" />
            </button>

            <div className="border-b border-white/5 pb-3">
              <h3 className="text-xl font-bold tracking-tight text-white">Event Registration</h3>
              <p className="text-xs text-slate-400 mt-1">Configure competition participation format for "{event.title}".</p>
            </div>

            {/* Stage 1: Selection (if both allowed and none chosen yet) */}
            {regType === "" && (
              <div className="space-y-4">
                <p className="text-xs text-slate-300">Choose how you want to participate in this challenge:</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <button
                    onClick={() => setRegType("solo")}
                    className="border border-white/10 hover:border-primary/40 bg-slate-950/30 p-5 rounded-2xl text-left space-y-2 group transition-all"
                  >
                    <User className="h-6 w-6 text-primary group-hover:scale-105 transition-transform" />
                    <h4 className="font-bold text-sm text-slate-200 group-hover:text-white">Solo Competitor</h4>
                    <p className="text-[10px] text-slate-500 leading-relaxed">Register as a single developer. Instant entry validation.</p>
                  </button>

                  <button
                    onClick={() => setRegType("team")}
                    className="border border-white/10 hover:border-secondary/40 bg-slate-950/30 p-5 rounded-2xl text-left space-y-2 group transition-all"
                  >
                    <Users className="h-6 w-6 text-secondary group-hover:scale-105 transition-transform" />
                    <h4 className="font-bold text-sm text-slate-200 group-hover:text-white">Team Challenge</h4>
                    <p className="text-[10px] text-slate-500 leading-relaxed">Invite teammates. Validated when teammates accept invitations.</p>
                  </button>
                </div>
              </div>
            )}

            {/* Stage 2 (Solo Form) */}
            {regType === "solo" && (
              <div className="space-y-4">
                <div className="bg-slate-950/40 p-4 border border-white/5 rounded-xl text-center space-y-2">
                  <p className="text-xs text-slate-300">
                    You are registering as a <strong className="text-primary">Solo Competitor</strong>.
                  </p>
                  <p className="text-[10px] text-slate-500 leading-relaxed">
                    By confirming, you will be registered immediately, and you can upload deliverables individually.
                  </p>
                </div>

                <div className="flex gap-3 pt-2">
                  {event.allowSolo && event.allowTeam && (
                    <button
                      onClick={() => setRegType("")}
                      className="px-4 py-2.5 border border-white/10 hover:bg-white/5 rounded-xl text-xs font-bold uppercase transition-colors"
                    >
                      Back
                    </button>
                  )}
                  <button
                    onClick={handleRegisterEvent}
                    disabled={registering || !regOpen}
                    className="flex-1 btn-primary py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider disabled:opacity-50"
                  >
                    {registering ? "Confirming..." : "Confirm Solo Registration"}
                  </button>
                </div>
              </div>
            )}

            {/* Stage 2 (Team Form) */}
            {regType === "team" && (
              <div className="space-y-5">
                {/* Team Name */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Team Name *</label>
                  <input
                    type="text"
                    required
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                    placeholder="e.g. Pixel Pioneers"
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-2.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-secondary"
                  />
                </div>

                {/* Add Teammate */}
                <div className="border-t border-white/5 pt-4 space-y-3">
                  <div className="flex justify-between items-center">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Invite Teammates</label>
                    <span className="text-[9px] font-bold text-slate-500 font-mono">
                      Added: {teammates.length + 1} / {event.maxTeamSize} (Min: {event.minTeamSize})
                    </span>
                  </div>

                  <form onSubmit={handleAddTeammate} className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={memberName}
                      onChange={(e) => setMemberName(e.target.value)}
                      placeholder="Teammate Name"
                      className="flex-1 bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none"
                    />
                    <input
                      type="email"
                      value={memberEmail}
                      onChange={(e) => setMemberEmail(e.target.value)}
                      placeholder="Teammate Email"
                      className="flex-1 bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="px-3 py-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 shrink-0"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add
                    </button>
                  </form>
                </div>

                {/* Invitees List */}
                {teammates.length > 0 && (
                  <div className="bg-slate-950/40 border border-white/5 rounded-xl p-3 divide-y divide-white/5 space-y-2.5 max-h-[160px] overflow-y-auto">
                    {teammates.map((t, idx) => (
                      <div key={idx} className="flex justify-between items-center py-1 text-[11px] first:pt-0 last:pb-0">
                        <div>
                          <p className="font-bold text-slate-300">{t.name}</p>
                          <p className="text-[10px] text-slate-500 font-mono mt-0.5">{t.email}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveTeammate(idx)}
                          className="text-red-400 hover:text-red-300 p-1 hover:bg-red-500/5 rounded"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Team Info Guidelines */}
                <div className="bg-slate-950/20 border border-secondary/10 p-3 rounded-lg text-[10px] text-slate-400">
                  <p>
                    * Teammates will receive an invite email with Accept / Decline controls.
                  </p>
                  <p className="mt-1">
                    * The team registration remains <strong>Pending</strong> until all invitees accept. If anyone declines, the registration collapses.
                  </p>
                </div>

                {/* Action Buttons */}
                <div className="flex gap-3 pt-2">
                  {event.allowSolo && event.allowTeam && (
                    <button
                      onClick={() => setRegType("")}
                      className="px-4 py-2.5 border border-white/10 hover:bg-white/5 rounded-xl text-xs font-bold uppercase transition-colors"
                      disabled={registering || !regOpen}
                    >
                      Back
                    </button>
                  )}
                  <button
                    onClick={handleRegisterEvent}
                    disabled={registering || !regOpen}
                    className="flex-1 btn-primary py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider disabled:opacity-50"
                  >
                    {registering ? "Submitting..." : "Submit Team Registration"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Live Team Monitoring Drawer */}
      <TeamMonitoringDrawer
        eventId={id}
        isOrganizer={isOrganizer}
        socket={socket}
        isOpen={showTeamDrawer}
        onClose={() => setShowTeamDrawer(false)}
      />
    </div>
  );
};

export default EventDetail;
