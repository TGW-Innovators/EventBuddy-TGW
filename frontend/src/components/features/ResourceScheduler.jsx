import React, { useState, useEffect, useCallback, useId, useMemo, useRef } from "react";
import {
  CalendarClock,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  RefreshCw,
  Plus,
  Trash2,
  MapPin,
  Mic,
  Wrench,
  Clock,
  Info,
  X,
  ArrowRight,
  Loader2,
} from "lucide-react";
import { schedulingService } from "../../services/schedulingService.js";
import {
  HOLD_STATUS_META,
  buildIsoWithOffset,
  formatDuration,
  formatInstantForOffset,
  formatOffsetLabel,
  formatReservationWindow,
  getLocalOffsetString,
  getTimezoneOffsetOptions,
  isEventSchedulable,
  parseOffsetMinutes,
  validateBookingInput,
} from "../../utils/scheduling.js";

function getInitialForm(defaultOffset) {
  return {
    venue: "",
    timezoneOffset: defaultOffset,
    start: "",
    end: "",
    speakers: "",
    resources: "",
    alternativeVenues: "",
  };
}

const ResourceScheduler = ({ eventId, event, canManage = true }) => {
  const formId = useId();
  const detectedOffset = useMemo(() => getLocalOffsetString(), []);
  const offsetOptions = useMemo(
    () => getTimezoneOffsetOptions(detectedOffset),
    [detectedOffset]
  );

  const [reservations, setReservations] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState(null);

  const [form, setForm] = useState(() => getInitialForm(detectedOffset));
  const [useCustomOffset, setUseCustomOffset] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState(null);
  const [conflictState, setConflictState] = useState(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [confirmReleaseId, setConfirmReleaseId] = useState(null);
  const [releasingId, setReleasingId] = useState(null);
  const [releaseError, setReleaseError] = useState(null);

  const abortRef = useRef(null);
  const requestSeqRef = useRef(0);

  const activeOffset =
    parseOffsetMinutes(form.timezoneOffset) !== null
      ? form.timezoneOffset.trim()
      : detectedOffset;
  const schedulable = isEventSchedulable(event);
  const isForbidden =
    !canManage ||
    listError?.kind === "forbidden" ||
    submitError?.kind === "forbidden" ||
    releaseError?.kind === "forbidden";

  const loadReservations = useCallback(async () => {
    if (!eventId || !canManage) {
      setLoadingList(false);
      setReservations([]);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoadingList(true);
    setListError(null);

    const result = await schedulingService.listReservations(eventId, {
      signal: controller.signal,
    });

    if (result.aborted || seq !== requestSeqRef.current) return;

    if (result.ok) {
      setReservations(result.reservations);
    } else {
      setListError(result.error);
    }
    setLoadingList(false);
  }, [eventId, canManage]);

  useEffect(() => {
    setForm(getInitialForm(detectedOffset));
    setUseCustomOffset(false);
    setFieldErrors({});
    setSubmitError(null);
    setConflictState(null);
    setStatusMessage("");
    setConfirmReleaseId(null);
    setReleaseError(null);
    loadReservations();
    return () => {
      abortRef.current?.abort();
    };
  }, [eventId, detectedOffset, loadReservations]);

  const handleFieldChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setFieldErrors((prev) => {
      if (!prev[field] && !prev.form) return prev;
      const next = { ...prev };
      delete next[field];
      delete next.form;
      return next;
    });
    setSubmitError(null);
    setStatusMessage("");
    if (field === "start" || field === "end" || field === "venue" || field === "timezoneOffset") {
      // Keep conflict alternatives visible only while the user decides to apply them;
      // clearing status messages avoids stale confirmation text.
    }
  };

  const handleOffsetSelectChange = (value) => {
    if (value === "__custom__") {
      setUseCustomOffset(true);
      handleFieldChange("timezoneOffset", "");
      return;
    }
    setUseCustomOffset(false);
    handleFieldChange("timezoneOffset", value);
  };

  const startIsoPreview = useMemo(() => {
    if (!form.start || !form.timezoneOffset) return "";
    const parsed = buildIsoWithOffset(form.start, form.timezoneOffset);
    return parsed.iso || "";
  }, [form.start, form.timezoneOffset]);

  const endIsoPreview = useMemo(() => {
    if (!form.end || !form.timezoneOffset) return "";
    const parsed = buildIsoWithOffset(form.end, form.timezoneOffset);
    return parsed.iso || "";
  }, [form.end, form.timezoneOffset]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitError(null);
    setStatusMessage("");

    if (!canManage || isForbidden) {
      setSubmitError({
        kind: "forbidden",
        message:
          "You do not have permission to create reservations for this event. Only the owning organizer or an administrator may manage scheduling.",
      });
      return;
    }

    const validation = validateBookingInput(form, event);
    if (!validation.valid) {
      setFieldErrors(validation.errors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    const result = await schedulingService.createReservation(
      eventId,
      validation.payload
    );
    setSubmitting(false);

    if (result.ok) {
      setConflictState(null);
      setReservations((prev) =>
        [...prev, result.reservation].sort((a, b) => {
          const diff = new Date(a.start).getTime() - new Date(b.start).getTime();
          if (diff !== 0) return diff;
          return String(a._id).localeCompare(String(b._id));
        })
      );
      setStatusMessage(
        `Confirmed hold created for "${result.reservation.venue}" (${formatReservationWindow(
          result.reservation.start,
          result.reservation.end,
          activeOffset
        )}).`
      );
      setForm((prev) => ({
        ...getInitialForm(prev.timezoneOffset),
      }));
      return;
    }

    if (result.error.kind === "conflict") {
      setConflictState({
        message: result.error.message,
        alternatives: result.error.alternatives,
      });
      return;
    }

    setConflictState(null);
    setSubmitError(result.error);
  };

  const handleApplyAlternative = (alt) => {
    const targetOffset =
      parseOffsetMinutes(form.timezoneOffset) !== null
        ? form.timezoneOffset.trim()
        : detectedOffset;

    setForm((prev) => ({
      ...prev,
      venue: alt.venue,
      timezoneOffset: targetOffset,
      start: formatInstantForOffset(alt.start, targetOffset),
      end: formatInstantForOffset(alt.end, targetOffset),
    }));
    setFieldErrors({});
    setSubmitError(null);
    setStatusMessage(
      `Loaded advisory suggestion for "${alt.venue}" (${formatOffsetLabel(
        targetOffset
      )}). No hold exists yet — submit the form to reserve atomically.`
    );
  };

  const handleRelease = async (reservationId) => {
    setReleasingId(reservationId);
    setReleaseError(null);
    setStatusMessage("");

    const result = await schedulingService.releaseReservation(
      eventId,
      reservationId
    );
    setReleasingId(null);

    if (result.ok) {
      setConfirmReleaseId(null);
      setReservations((prev) => prev.filter((item) => item._id !== reservationId));
      setStatusMessage("Reservation hold released.");
      return;
    }

    setReleaseError(result.error);
  };

  const eventWindowLabel = useMemo(() => {
    if (!event?.eventStart || !event?.eventEnd) return null;
    return formatReservationWindow(event.eventStart, event.eventEnd, activeOffset);
  }, [event?.eventStart, event?.eventEnd, activeOffset]);

  const offsetSelectValue = useCustomOffset
    ? "__custom__"
    : offsetOptions.some((opt) => opt.value === form.timezoneOffset)
      ? form.timezoneOffset
      : form.timezoneOffset === ""
        ? ""
        : "__custom__";

  return (
    <div className="space-y-6" data-testid="resource-scheduler">
      {/* Header */}
      <div className="glass-card p-6 sm:p-8 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <CalendarClock className="h-5 w-5 text-primary" />
              <h2 className="text-xl font-bold text-white">
                Resource &amp; Venue Scheduling
              </h2>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed max-w-2xl">
              Reserve venues, speakers, and shared equipment using the transactional
              conflict-safe scheduling engine. Identifiers are shared globally across
              events — use consistent canonical names for the same physical room,
              person, or equipment.
            </p>
            {eventWindowLabel && (
              <p className="text-[11px] text-slate-300 flex items-center gap-1.5 pt-1">
                <Clock className="h-3.5 w-3.5 text-secondary shrink-0" />
                <span>
                  Active event window:{" "}
                  <strong className="font-semibold text-white">
                    {eventWindowLabel}
                  </strong>
                </span>
              </p>
            )}
          </div>

          {canManage && (
            <button
              type="button"
              onClick={loadReservations}
              disabled={loadingList}
              className="px-3.5 py-2 bg-slate-900/70 hover:bg-slate-800 border border-white/10 rounded-xl text-xs font-semibold text-slate-200 flex items-center gap-1.5 self-start transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>
          )}
        </div>

        {/* Hold Legend */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-white/5 text-[11px]">
          <div className="flex items-start gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-emerald-300">
                {HOLD_STATUS_META.confirmed.label}
              </p>
              <p className="text-slate-400">
                {HOLD_STATUS_META.confirmed.description}
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-xl border border-dashed border-amber-400/40 bg-amber-500/5 px-3 py-2">
            <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-amber-200">
                {HOLD_STATUS_META.advisory.label}
              </p>
              <p className="text-slate-400">
                {HOLD_STATUS_META.advisory.description}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Permission Banner */}
      {isForbidden && (
        <div
          role="alert"
          data-testid="scheduling-forbidden"
          className="rounded-2xl border border-red-500/30 bg-red-500/10 p-5 flex items-start gap-3 text-sm text-red-200"
        >
          <ShieldAlert className="h-5 w-5 text-red-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold text-red-300">Access Restricted</p>
            <p className="text-xs leading-relaxed text-red-200/90">
              {listError?.message ||
                submitError?.message ||
                releaseError?.message ||
                "Only the owning organizer or an administrator can view or manage scheduling reservations for this event."}
            </p>
          </div>
        </div>
      )}

      {/* Status / Confirmation Feedback */}
      {statusMessage && (
        <div
          role="status"
          data-testid="scheduling-status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2">
            <Info className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{statusMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage("")}
            aria-label="Dismiss notification"
            className="text-emerald-300/70 hover:text-emerald-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* HTTP 409 Conflict Alternatives Panel */}
      {conflictState && (
        <section
          role="alert"
          aria-labelledby={`${formId}-conflict-title`}
          data-testid="scheduling-conflict"
          className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-300 shrink-0" />
                <h3
                  id={`${formId}-conflict-title`}
                  className="text-base font-bold text-amber-200"
                >
                  Conflict — {conflictState.message} (No Hold Created)
                </h3>
              </div>
              <p className="text-xs text-amber-100/90 leading-relaxed">
                Your requested reservation was not created. Any alternatives listed
                below are <strong>advisory suggestions only</strong> and are{" "}
                <strong>not holds</strong> — another event may book them before you
                submit. Availability is revalidated atomically when you click{" "}
                <strong>Reserve Resources</strong>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setConflictState(null)}
              aria-label="Dismiss conflict alternatives"
              className="p-1 rounded-lg text-amber-200/70 hover:text-white hover:bg-white/10"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {conflictState.alternatives.length === 0 ? (
            <p className="text-xs text-amber-100/80 italic bg-slate-950/40 border border-dashed border-amber-400/30 rounded-xl px-4 py-3">
              No conflict-free alternative slots were found in the next 24 hours
              within the event window. Try specifying alternative venues or adjusting
              your time range.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {conflictState.alternatives.map((alt, idx) => {
                const duration = formatDuration(alt.start, alt.end);
                return (
                  <div
                    key={`${alt.venue}-${alt.start}-${idx}`}
                    data-testid="scheduling-alternative"
                    className="rounded-xl border border-dashed border-amber-400/50 bg-slate-950/60 p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500/15 text-amber-200 border border-dashed border-amber-400/50">
                          <AlertTriangle className="h-3 w-3" />
                          Advisory · Not Held
                        </span>
                        {duration && (
                          <span className="text-[10px] font-mono text-slate-400">
                            {duration}
                          </span>
                        )}
                      </div>

                      <p className="text-sm font-bold text-white flex items-center gap-1.5">
                        <MapPin className="h-4 w-4 text-amber-300 shrink-0" />
                        <span>{alt.venue}</span>
                      </p>

                      <p className="text-xs text-slate-200">
                        {formatReservationWindow(alt.start, alt.end, activeOffset)}
                      </p>
                      <p className="text-[10px] font-mono text-slate-500">
                        UTC: {new Date(alt.start).toISOString()} →{" "}
                        {new Date(alt.end).toISOString()}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleApplyAlternative(alt)}
                      className="w-full px-3 py-2 rounded-lg border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-100 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <span>Use This Slot</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Create Reservation Form */}
        <div className="lg:col-span-2">
          <form
            onSubmit={handleSubmit}
            noValidate
            aria-labelledby={`${formId}-heading`}
            className="glass-card p-6 space-y-4"
          >
            <h3
              id={`${formId}-heading`}
              className="text-base font-bold text-primary pb-2 border-b border-white/5 flex items-center gap-2"
            >
              <Plus className="h-4 w-4" />
              <span>Reserve Venue / Resources</span>
            </h3>

            {!schedulable && event && (
              <div
                role="status"
                className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
              >
                New reservations are disabled because this event is{" "}
                <strong>{event.status}</strong>. You can still review or release
                existing holds.
              </div>
            )}

            {fieldErrors.form && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"
              >
                {fieldErrors.form}
              </div>
            )}

            {submitError && submitError.kind !== "forbidden" && (
              <div
                role="alert"
                data-testid="scheduling-submit-error"
                className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"
              >
                {submitError.message}
              </div>
            )}

            {/* Venue */}
            <div className="space-y-1">
              <label
                htmlFor={`${formId}-venue`}
                className="text-xs font-semibold uppercase tracking-wider text-slate-300"
              >
                Venue *
              </label>
              <input
                id={`${formId}-venue`}
                name="venue"
                type="text"
                value={form.venue}
                onChange={(e) => handleFieldChange("venue", e.target.value)}
                placeholder="e.g. main-auditorium"
                maxLength={120}
                disabled={submitting || !schedulable || isForbidden}
                aria-invalid={Boolean(fieldErrors.venue)}
                aria-describedby={fieldErrors.venue ? `${formId}-venue-err` : undefined}
                className="w-full rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50"
              />
              {fieldErrors.venue && (
                <p id={`${formId}-venue-err`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.venue}
                </p>
              )}
            </div>

            {/* Required Timezone Offset */}
            <div className="space-y-1">
              <label
                htmlFor={`${formId}-tz`}
                className="text-xs font-semibold uppercase tracking-wider text-slate-300"
              >
                Timezone Offset *
              </label>
              <select
                id={`${formId}-tz`}
                name="timezoneOffsetSelect"
                value={offsetSelectValue}
                onChange={(e) => handleOffsetSelectChange(e.target.value)}
                disabled={submitting || !schedulable || isForbidden}
                aria-invalid={Boolean(fieldErrors.timezoneOffset)}
                aria-describedby={
                  fieldErrors.timezoneOffset
                    ? `${formId}-tz-err`
                    : `${formId}-tz-help`
                }
                className="w-full rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50"
              >
                <option value="">Select timezone offset...</option>
                {offsetOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
                <option value="__custom__">Custom offset (±HH:MM)...</option>
              </select>

              {(useCustomOffset ||
                (form.timezoneOffset !== "" &&
                  !offsetOptions.some((opt) => opt.value === form.timezoneOffset))) && (
                <input
                  id={`${formId}-tz-custom`}
                  name="timezoneOffset"
                  type="text"
                  value={form.timezoneOffset}
                  onChange={(e) => handleFieldChange("timezoneOffset", e.target.value)}
                  placeholder="e.g. +05:30, -04:00, or Z"
                  aria-label="Custom timezone offset"
                  disabled={submitting || !schedulable || isForbidden}
                  aria-invalid={Boolean(fieldErrors.timezoneOffset)}
                  className="w-full mt-2 rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
              )}

              <p id={`${formId}-tz-help`} className="text-[10px] text-slate-500">
                Explicit UTC offset required so start and end instants are unambiguous.
              </p>
              {fieldErrors.timezoneOffset && (
                <p id={`${formId}-tz-err`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.timezoneOffset}
                </p>
              )}
            </div>

            {/* Start Date & Time */}
            <div className="space-y-1">
              <label
                htmlFor={`${formId}-start`}
                className="text-xs font-semibold uppercase tracking-wider text-slate-300"
              >
                Start Date &amp; Time *
              </label>
              <input
                id={`${formId}-start`}
                name="start"
                type="datetime-local"
                value={form.start}
                onChange={(e) => handleFieldChange("start", e.target.value)}
                disabled={submitting || !schedulable || isForbidden}
                aria-invalid={Boolean(fieldErrors.start)}
                aria-describedby={
                  fieldErrors.start ? `${formId}-start-err` : undefined
                }
                className="w-full rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50"
              />
              {startIsoPreview && (
                <p className="text-[10px] font-mono text-slate-400">
                  Sent as: {startIsoPreview}
                </p>
              )}
              {fieldErrors.start && (
                <p id={`${formId}-start-err`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.start}
                </p>
              )}
            </div>

            {/* End Date & Time */}
            <div className="space-y-1">
              <label
                htmlFor={`${formId}-end`}
                className="text-xs font-semibold uppercase tracking-wider text-slate-300"
              >
                End Date &amp; Time *
              </label>
              <input
                id={`${formId}-end`}
                name="end"
                type="datetime-local"
                value={form.end}
                onChange={(e) => handleFieldChange("end", e.target.value)}
                disabled={submitting || !schedulable || isForbidden}
                aria-invalid={Boolean(fieldErrors.end)}
                aria-describedby={
                  fieldErrors.end ? `${formId}-end-err` : `${formId}-end-help`
                }
                className="w-full rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50"
              />
              {endIsoPreview && (
                <p className="text-[10px] font-mono text-slate-400">
                  Sent as: {endIsoPreview}
                </p>
              )}
              <p id={`${formId}-end-help`} className="text-[10px] text-slate-500">
                Bookings must fit within the event window and last at most 24 hours.
              </p>
              {fieldErrors.end && (
                <p id={`${formId}-end-err`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.end}
                </p>
              )}
            </div>

            {/* Speakers */}
            <div className="space-y-1">
              <label
                htmlFor={`${formId}-speakers`}
                className="text-xs font-semibold uppercase tracking-wider text-slate-300"
              >
                Speakers (optional)
              </label>
              <textarea
                id={`${formId}-speakers`}
                name="speakers"
                rows={2}
                value={form.speakers}
                onChange={(e) => handleFieldChange("speakers", e.target.value)}
                placeholder="Comma or newline separated, e.g. Dr. Rao, Alex Rivera"
                disabled={submitting || !schedulable || isForbidden}
                aria-invalid={Boolean(fieldErrors.speakers)}
                aria-describedby={
                  fieldErrors.speakers ? `${formId}-speakers-err` : undefined
                }
                className="w-full rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-50"
              />
              {fieldErrors.speakers && (
                <p id={`${formId}-speakers-err`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.speakers}
                </p>
              )}
            </div>

            {/* Resources */}
            <div className="space-y-1">
              <label
                htmlFor={`${formId}-resources`}
                className="text-xs font-semibold uppercase tracking-wider text-slate-300"
              >
                Equipment / Resources (optional)
              </label>
              <textarea
                id={`${formId}-resources`}
                name="resources"
                rows={2}
                value={form.resources}
                onChange={(e) => handleFieldChange("resources", e.target.value)}
                placeholder="Comma or newline separated, e.g. projector-1, wireless-mic-a"
                disabled={submitting || !schedulable || isForbidden}
                aria-invalid={Boolean(fieldErrors.resources)}
                aria-describedby={
                  fieldErrors.resources ? `${formId}-resources-err` : undefined
                }
                className="w-full rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-50"
              />
              {fieldErrors.resources && (
                <p id={`${formId}-resources-err`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.resources}
                </p>
              )}
            </div>

            {/* Alternative Venues */}
            <div className="space-y-1">
              <label
                htmlFor={`${formId}-alt-venues`}
                className="text-xs font-semibold uppercase tracking-wider text-slate-300"
              >
                Alternative Venues (optional)
              </label>
              <textarea
                id={`${formId}-alt-venues`}
                name="alternativeVenues"
                rows={2}
                value={form.alternativeVenues}
                onChange={(e) =>
                  handleFieldChange("alternativeVenues", e.target.value)
                }
                placeholder="Backup rooms considered if this slot conflicts (max 10)"
                disabled={submitting || !schedulable || isForbidden}
                aria-invalid={Boolean(fieldErrors.alternativeVenues)}
                aria-describedby={
                  fieldErrors.alternativeVenues
                    ? `${formId}-alt-venues-err`
                    : undefined
                }
                className="w-full rounded-xl bg-slate-900/60 border border-white/10 px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-50"
              />
              {fieldErrors.alternativeVenues && (
                <p id={`${formId}-alt-venues-err`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.alternativeVenues}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting || !schedulable || isForbidden}
              className="w-full btn-primary py-2.5 px-4 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Reserving...</span>
                </>
              ) : (
                <>
                  <CalendarClock className="h-4 w-4" />
                  <span>Reserve Resources</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* Confirmed Reservations List */}
        <div className="lg:col-span-3 space-y-4">
          <div className="glass-card p-6 space-y-4">
            <div className="flex items-center justify-between gap-3 border-b border-white/5 pb-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <span>Confirmed Reservations</span>
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Displaying times in{" "}
                  <strong className="text-slate-200">
                    {formatOffsetLabel(activeOffset)}
                  </strong>
                </p>
              </div>
              <span className="text-xs font-bold text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-3 py-1 rounded-full">
                {reservations.length}{" "}
                {reservations.length === 1 ? "hold" : "holds"}
              </span>
            </div>

            {releaseError && releaseError.kind !== "forbidden" && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300"
              >
                {releaseError.message}
              </div>
            )}

            {loadingList ? (
              <div
                role="status"
                className="py-10 flex flex-col items-center gap-2 text-xs text-slate-400"
              >
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                <span>Loading reservations...</span>
              </div>
            ) : listError && listError.kind !== "forbidden" ? (
              <div
                role="alert"
                data-testid="scheduling-list-error"
                className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-200"
              >
                <span>{listError.message}</span>
                <button
                  type="button"
                  onClick={loadReservations}
                  className="px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-100 font-semibold self-start sm:self-auto"
                >
                  Retry
                </button>
              </div>
            ) : isForbidden ? (
              <p className="text-xs text-slate-500 italic py-6 text-center">
                Reservation list is hidden because scheduling access is restricted.
              </p>
            ) : reservations.length === 0 ? (
              <div className="py-10 text-center space-y-2 border border-dashed border-white/10 rounded-xl bg-slate-950/30">
                <CalendarClock className="h-7 w-7 text-slate-600 mx-auto" />
                <p className="text-sm font-semibold text-slate-300">
                  No reservations yet
                </p>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Create a reservation using the form to lock a venue, speaker, or
                  equipment slot for this event.
                </p>
              </div>
            ) : (
              <div className="space-y-3" data-testid="scheduling-reservations-list">
                {reservations.map((res) => {
                  const duration = formatDuration(res.start, res.end);
                  const isConfirming = confirmReleaseId === res._id;
                  const isReleasing = releasingId === res._id;
                  return (
                    <article
                      key={res._id}
                      data-testid="scheduling-reservation-card"
                      className="rounded-xl border border-emerald-500/25 bg-slate-950/50 p-4 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              <CheckCircle2 className="h-3 w-3" />
                              Confirmed Hold
                            </span>
                            {duration && (
                              <span className="text-[10px] font-mono text-slate-400">
                                {duration}
                              </span>
                            )}
                          </div>

                          <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                            <MapPin className="h-4 w-4 text-primary shrink-0" />
                            <span className="break-words">{res.venue}</span>
                          </h4>

                          <p className="text-xs text-slate-200">
                            {formatReservationWindow(
                              res.start,
                              res.end,
                              activeOffset
                            )}
                          </p>
                          <p className="text-[10px] font-mono text-slate-500 break-all">
                            UTC: {new Date(res.start).toISOString()} →{" "}
                            {new Date(res.end).toISOString()}
                          </p>
                        </div>

                        <div className="shrink-0 flex items-center gap-2">
                          {isConfirming ? (
                            <div className="flex items-center gap-2 bg-red-500/10 border border-red-500/30 rounded-lg px-2.5 py-1.5">
                              <span className="text-[11px] font-semibold text-red-200">
                                Release hold?
                              </span>
                              <button
                                type="button"
                                onClick={() => handleRelease(res._id)}
                                disabled={isReleasing}
                                className="px-2 py-1 rounded bg-red-500 hover:bg-red-600 text-white text-[10px] font-bold uppercase disabled:opacity-50"
                              >
                                {isReleasing ? "Releasing..." : "Confirm"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmReleaseId(null)}
                                disabled={isReleasing}
                                className="px-2 py-1 rounded border border-white/10 text-slate-300 hover:text-white text-[10px] font-semibold disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setReleaseError(null);
                                setConfirmReleaseId(res._id);
                              }}
                              className="px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-red-300 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Release</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Speakers & Resources */}
                      {((res.speakers && res.speakers.length > 0) ||
                        (res.resources && res.resources.length > 0)) && (
                        <div className="flex flex-col sm:flex-row gap-3 pt-2 border-t border-white/5 text-xs">
                          {res.speakers && res.speakers.length > 0 && (
                            <div className="flex-1 space-y-1">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                                <Mic className="h-3 w-3 text-secondary" />
                                Speakers
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {res.speakers.map((speaker) => (
                                  <span
                                    key={speaker}
                                    className="px-2 py-0.5 rounded-md bg-secondary/10 border border-secondary/25 text-secondary text-[11px]"
                                  >
                                    {speaker}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          {res.resources && res.resources.length > 0 && (
                            <div className="flex-1 space-y-1">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                                <Wrench className="h-3 w-3 text-cyan-400" />
                                Resources
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {res.resources.map((resource) => (
                                  <span
                                    key={resource}
                                    className="px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 text-[11px]"
                                  >
                                    {resource}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ResourceScheduler;
