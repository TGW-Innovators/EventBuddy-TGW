import React, { useState, useEffect, useRef } from "react";
import { useParams, Link } from "react-router-dom";
import api from "../services/api";
import { toast } from "react-hot-toast";
import {
  mergeScheduledEmailPage,
  SCHEDULED_EMAIL_PAGE_SIZE,
} from "../utils/scheduledEmailHistory";
import { validateCustomRecipients } from "../utils/scheduledEmailEditing";
import {
  Mail,
  Clock,
  Send,
  X,
  Calendar,
  ArrowLeft,
  Users,
  CheckCircle,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Zap,
  Inbox,
  Edit2,
  Save,
} from "lucide-react";
import {
  EMPTY_EMAIL_FORM,
  getEditLockedReason,
  getEmailChanges,
  parseCustomRecipients,
  toEmailForm,
  toEmailPayload,
} from "../utils/scheduledEmailEditing";

const AUDIENCE_OPTIONS = [
  { value: "all_registered", label: "All Registered Participants" },
  { value: "shortlisted", label: "Shortlisted Only" },
  { value: "rejected", label: "Rejected Submissions" },
  { value: "custom", label: "Custom Recipients" },
];

const STATUS_CONFIG = {
  scheduled: {
    color: "bg-violet-500/10 text-violet-400 border-violet-500/20",
    icon: Clock,
    label: "Scheduled",
  },
  sending: {
    color: "bg-sky-500/10 text-sky-400 border-sky-500/20",
    icon: RefreshCw,
    label: "Sending",
  },
  sent: {
    color: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
    icon: CheckCircle,
    label: "Sent",
  },
  failed: {
    color: "bg-red-500/10 text-red-400 border-red-500/20",
    icon: XCircle,
    label: "Failed",
  },
  cancelled: {
    color: "bg-slate-500/10 text-slate-400 border-slate-500/20",
    icon: X,
    label: "Cancelled",
  },
  no_recipients: {
    color: "bg-amber-500/10 text-amber-400 border-amber-500/20",
    icon: AlertTriangle,
    label: "No Recipients",
  },
};

const EmailScheduler = () => {
  const { id } = useParams();

  // Compose state
  const [subject, setSubject] = useState("");
  const [htmlContent, setHtmlContent] = useState("");
  const [targetAudience, setTargetAudience] = useState("all_registered");
  const [customEmails, setCustomEmails] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const form = { subject, htmlContent, targetAudience, customEmails, scheduledAt };

  // Edit state
  const [editing, setEditing] = useState(null);
  const subjectRef = useRef(null);
  const draftRef = useRef(null);
  const returnToRef = useRef(null);

  // List state
  const [emails, setEmails] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotalCount, setHistoryTotalCount] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [sendingNow, setSendingNow] = useState(false);
  const [actionLoading, setActionLoading] = useState(null);

  const fetchEmails = async ({ page = 1, append = false } = {}) => {
    try {
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      const res = await api.get(`/email-scheduler/event/${id}`, {
        params: { page, limit: SCHEDULED_EMAIL_PAGE_SIZE },
      });
      if (res.data && res.data.success) {
        const incoming = res.data.scheduledEmails || [];
        setEmails((prev) => (append ? mergeScheduledEmailPage(prev, incoming) : incoming));
        setHistoryPage(res.data.currentPage || page);
        setHistoryTotalCount(res.data.totalCount ?? incoming.length);
        setHistoryHasMore(Boolean(res.data.hasMore));
      }
    } catch (err) {
      // Error handled by interceptor
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const handleLoadMoreEmails = () => {
    if (loadingMore || !historyHasMore) return;
    fetchEmails({ page: historyPage + 1, append: true });
  };

  useEffect(() => {
    fetchEmails();
  }, [id]);

  // Saving reloads the table, so wait for its rows before moving focus back.
  useEffect(() => {
    if (loading || editing || !returnToRef.current) return;
    document.getElementById(returnToRef.current)?.focus();
    returnToRef.current = null;
  }, [loading, editing]);

  const fillForm = (values) => {
    setSubject(values.subject);
    setHtmlContent(values.htmlContent);
    setTargetAudience(values.targetAudience);
    setCustomEmails(values.customEmails);
    setScheduledAt(values.scheduledAt);
  };

  const resetForm = () => fillForm(EMPTY_EMAIL_FORM);

  const startEditing = (email) => {
    // A half-written new email comes back when the edit ends.
    if (!editing) draftRef.current = form;
    setEditing(email);
    fillForm(toEmailForm(email));
    subjectRef.current?.focus();
    // Safari moves focus here without scrolling to it.
    subjectRef.current?.scrollIntoView({ block: "center" });
  };

  const stopEditing = () => {
    returnToRef.current = `email-${editing._id}`;
    setEditing(null);
    fillForm(draftRef.current);
  };

  // A worker may have claimed the email since the edit began, so check the latest row.
  const editLockedReason = editing &&
    getEditLockedReason(emails.find((email) => email._id === editing._id) || editing);

  const handleScheduleEmail = async (e) => {
    e.preventDefault();

    if (!subject.trim() || !htmlContent.trim() || !scheduledAt) {
      toast.error("Please fill in subject, content, and schedule date/time.");
      return;
    }

    if (targetAudience === "custom") {
      const recipientError = validateCustomRecipients(parseCustomRecipients(customEmails));
      if (recipientError) {
        toast.error(recipientError);
        return;
      }
    }

    const payload = editing ? getEmailChanges(editing, form) : toEmailPayload(form);
    if (editing && Object.keys(payload).length === 0) {
      toast("No changes to save.");
      stopEditing();
      return;
    }

    try {
      setScheduling(true);
      const res = editing
        ? await api.put(`/email-scheduler/${editing._id}`, payload)
        : await api.post(`/email-scheduler/event/${id}`, payload);
      if (res.data && res.data.success) {
        toast.success(res.data.message);
        if (editing) stopEditing();
        else resetForm();
        fetchEmails();
      }
    } catch (err) {
      // Error handled by interceptor
      if (editing && err.response?.status === 409) {
        // The refusal locks the form, the reloaded list may not hold this row.
        setEditing({ ...editing, status: "sending" });
        fetchEmails();
      }
    } finally {
      setScheduling(false);
    }
  };

  const handleSendNowCompose = async (e) => {
    e.preventDefault();

    if (!subject.trim() || !htmlContent.trim()) {
      toast.error("Please fill in subject and content.");
      return;
    }

    if (targetAudience === "custom") {
      const recipientError = validateCustomRecipients(parseCustomRecipients(customEmails));
      if (recipientError) {
        toast.error(recipientError);
        return;
      }
    }

    try {
      setSendingNow(true);

      // First schedule it with current time
      const payload = {
        subject: subject.trim(),
        htmlContent: htmlContent.trim(),
        targetAudience,
        scheduledAt: new Date().toISOString(),
      };

      if (targetAudience === "custom") {
        payload.customRecipients = parseCustomRecipients(customEmails);
      }

      const createRes = await api.post(`/email-scheduler/event/${id}`, payload);
      if (createRes.data && createRes.data.success) {
        // Now trigger send-now
        const emailId = createRes.data.scheduledEmail._id;
        const sendRes = await api.post(`/email-scheduler/${emailId}/send-now`);
        if (sendRes.data && sendRes.data.success) {
          toast.success(sendRes.data.message);
          resetForm();
          fetchEmails();
        }
      }
    } catch (err) {
      // Error handled by interceptor
    } finally {
      setSendingNow(false);
    }
  };

  const handleCancel = async (emailId) => {
    try {
      setActionLoading(emailId);
      const res = await api.put(`/email-scheduler/${emailId}/cancel`);
      if (res.data && res.data.success) {
        toast.success("Email cancelled.");
        fetchEmails();
      }
    } catch (err) {
      // Error handled by interceptor
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendNow = async (emailId) => {
    try {
      setActionLoading(emailId);
      const res = await api.post(`/email-scheduler/${emailId}/send-now`);
      if (res.data && res.data.success) {
        toast.success(res.data.message);
        fetchEmails();
      }
    } catch (err) {
      // Error handled by interceptor
    } finally {
      setActionLoading(null);
    }
  };

  const getAudienceLabel = (value) => {
    const opt = AUDIENCE_OPTIONS.find((o) => o.value === value);
    return opt ? opt.label : value;
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return "—";
    return new Date(dateStr).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white relative overflow-hidden py-12 px-4">
      {/* Glow Orbs */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-violet-600/5 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 translate-x-1/2 translate-y-1/2 w-96 h-96 bg-emerald-600/5 rounded-full blur-[120px] pointer-events-none" />

      <div className="max-w-7xl mx-auto space-y-8 relative z-10">
        {/* Back Link */}
        <Link
          to="/organizer"
          className="flex items-center gap-1.5 text-slate-400 hover:text-white text-sm font-semibold transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Organizer Workspace</span>
        </Link>

        {/* Page Title */}
        <div>
          <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold uppercase tracking-wider">
            <Mail className="h-4 w-4" />
            <span>EMAIL AUTOMATION ENGINE</span>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight mt-1">
            Automated Email Scheduler
          </h1>
          <p className="text-slate-400 text-sm mt-1">
            Compose, schedule, and send mass emails to your event participants.
          </p>
        </div>

        {/* Compose Section */}
        <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-6">
          <div className="flex items-center gap-2 border-b border-white/5 pb-3">
            <Zap className="h-5 w-5 text-violet-400" />
            <h3 id="compose-heading" className="font-bold text-sm">
              {editing ? "Edit Scheduled Email" : "Compose Email"}
            </h3>
          </div>

          <form aria-labelledby="compose-heading" className="space-y-5">
            {/* Subject */}
            <div className="space-y-1.5">
              <label htmlFor="email-subject" className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Email Subject *
              </label>
              <input
                id="email-subject"
                ref={subjectRef}
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="e.g. Important Update: Hackathon Schedule Change"
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-sm text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>

            {/* HTML Content */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Email Body (HTML Content) *
              </label>
              <textarea
                rows={8}
                value={htmlContent}
                onChange={(e) => setHtmlContent(e.target.value)}
                placeholder={`<h2>Hello Hackers!</h2>\n<p>We're excited to announce that...</p>\n<p>See you there!</p>`}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-sm text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-emerald-500 font-mono"
              />
              <p className="text-[10px] text-slate-500">
                Supports HTML tags: &lt;h2&gt;, &lt;p&gt;, &lt;strong&gt;,
                &lt;a&gt;, &lt;ul&gt;, &lt;li&gt;, etc.
              </p>
            </div>

            {/* Row: Audience + Schedule */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Target Audience */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Target Audience
                </label>
                <select
                  value={targetAudience}
                  onChange={(e) => setTargetAudience(e.target.value)}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                >
                  {AUDIENCE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Schedule Date/Time */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Schedule Date & Time
                </label>
                <input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>
            </div>

            {/* Custom Recipients */}
            {targetAudience === "custom" && (
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Custom Recipient Emails (comma-separated)
                </label>
                <input
                  type="text"
                  value={customEmails}
                  onChange={(e) => setCustomEmails(e.target.value)}
                  placeholder="john@example.com, jane@example.com, dev@company.com"
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-sm text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
                {customEmails.trim() && (
                  <p className="text-[10px] text-slate-500">
                    {parseCustomRecipients(customEmails).length} recipient(s)
                    detected
                  </p>
                )}
              </div>
            )}

            {editLockedReason && (
              <p role="alert" className="text-xs text-amber-400">
                {editLockedReason}. Your changes were not saved.
              </p>
            )}

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <button
                type="button"
                onClick={handleScheduleEmail}
                disabled={scheduling || sendingNow || Boolean(editLockedReason)}
                className="flex-1 py-3 bg-gradient-to-r from-violet-600 to-violet-500 hover:opacity-95 text-white font-bold rounded-xl text-xs uppercase tracking-wider disabled:opacity-50 flex items-center justify-center gap-2 shadow-md shadow-violet-600/10 transition-all"
              >
                {scheduling ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    <span>{editing ? "Saving..." : "Scheduling..."}</span>
                  </>
                ) : (
                  <>
                    {editing ? <Save className="h-4 w-4" /> : <Calendar className="h-4 w-4" />}
                    <span>{editing ? "Save Changes" : "Schedule Email"}</span>
                  </>
                )}
              </button>

              {editing ? (
                <button
                  type="button"
                  onClick={stopEditing}
                  disabled={scheduling}
                  className="flex-1 py-3 bg-white/5 hover:bg-white/10 border border-white/10 text-white font-bold rounded-xl text-xs uppercase tracking-wider disabled:opacity-50 flex items-center justify-center gap-2 transition-all"
                >
                  <X className="h-4 w-4" />
                  <span>Cancel Edit</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSendNowCompose}
                  disabled={scheduling || sendingNow}
                  className="flex-1 py-3 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:opacity-95 text-white font-bold rounded-xl text-xs uppercase tracking-wider disabled:opacity-50 flex items-center justify-center gap-2 shadow-md shadow-emerald-600/10 transition-all"
                >
                  {sendingNow ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      <span>Sending...</span>
                    </>
                  ) : (
                    <>
                      <Send className="h-4 w-4" />
                      <span>Send Now</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </form>
        </div>

        {/* Scheduled Emails Table */}
        <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
          <div className="flex items-center justify-between border-b border-white/5 pb-3">
            <div className="flex items-center gap-2">
              <Inbox className="h-5 w-5 text-emerald-400" />
              <h3 className="font-bold text-sm">
                Email Campaign History ({historyTotalCount})
              </h3>
            </div>
            <button
              onClick={() => fetchEmails()}
              className="px-3 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-[10px] font-bold uppercase flex items-center gap-1 transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>

          {loading ? (
            <div className="text-center py-16">
              <RefreshCw className="h-8 w-8 text-slate-600 mx-auto mb-3 animate-spin" />
              <p className="text-xs text-slate-500">
                Loading scheduled emails...
              </p>
            </div>
          ) : emails.length === 0 ? (
            <div className="text-center py-16 border border-dashed border-white/10 rounded-2xl">
              <Mail className="h-10 w-10 text-slate-600 mx-auto mb-3" />
              <p className="text-xs text-slate-400">
                No emails scheduled yet. Use the compose section above to create
                your first campaign.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-white/10 text-slate-400 font-bold">
                    <th className="pb-3">Subject</th>
                    <th className="pb-3">Audience</th>
                    <th className="pb-3">Scheduled At</th>
                    <th className="pb-3">Status</th>
                    <th className="pb-3">Sent</th>
                    <th className="pb-3">Failed</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {emails.map((email) => {
                    const statusInfo = STATUS_CONFIG[email.status] || STATUS_CONFIG.scheduled;
                    const StatusIcon = statusInfo.icon;
                    const lockedReason = getEditLockedReason(email);
                    const isEditing = editing?._id === email._id;

                    return (
                      <tr
                        key={email._id}
                        id={`email-${email._id}`}
                        tabIndex={-1}
                        className={`hover:bg-white/[0.02] group ${isEditing ? "bg-violet-500/5" : ""}`}
                      >
                        <td className="py-3.5 font-bold text-slate-200 max-w-[200px] truncate" title={email.subject}>
                          {email.subject}
                        </td>
                        <td className="py-3.5 text-slate-400">
                          <span className="flex items-center gap-1">
                            <Users className="h-3 w-3" />
                            {getAudienceLabel(email.targetAudience)}
                          </span>
                        </td>
                        <td className="py-3.5 text-slate-400 font-mono text-[11px]">
                          {formatDate(email.scheduledAt)}
                        </td>
                        <td className="py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-bold text-[9px] uppercase tracking-wider border ${statusInfo.color}`}
                          >
                            <StatusIcon className={`h-3 w-3 ${email.status === "sending" ? "animate-spin" : ""}`} />
                            {statusInfo.label}
                          </span>
                        </td>
                        <td className="py-3.5 font-mono text-emerald-400">
                          {email.sentCount}
                        </td>
                        <td className="py-3.5 font-mono text-red-400">
                          {email.failedCount}
                        </td>
                        <td className="py-3.5 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => startEditing(email)}
                              disabled={Boolean(lockedReason) || isEditing || scheduling || sendingNow || actionLoading === email._id}
                              className="px-2.5 py-1 bg-violet-500/10 hover:bg-violet-500/20 border border-violet-500/20 rounded-lg text-[10px] font-bold uppercase text-violet-400 transition-all disabled:bg-white/5 disabled:border-white/10 disabled:text-slate-500 disabled:cursor-not-allowed flex items-center gap-1"
                              title={lockedReason || "Edit this email"}
                              aria-label={`Edit ${email.subject}`}
                            >
                              <Edit2 className="h-3 w-3" />
                              Edit
                            </button>
                            {email.status === "scheduled" && (
                              <>
                                <button
                                  onClick={() => handleSendNow(email._id)}
                                  disabled={actionLoading === email._id || isEditing}
                                  className="px-2.5 py-1 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 rounded-lg text-[10px] font-bold uppercase text-emerald-400 transition-all disabled:opacity-50 flex items-center gap-1"
                                  title={isEditing ? "Save or cancel your edit first" : "Send immediately"}
                                >
                                  <Send className="h-3 w-3" />
                                  Send
                                </button>
                                <button
                                  onClick={() => handleCancel(email._id)}
                                  disabled={actionLoading === email._id || isEditing}
                                  className="px-2.5 py-1 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 rounded-lg text-[10px] font-bold uppercase text-red-400 transition-all disabled:opacity-50 flex items-center gap-1"
                                  title={isEditing ? "Save or cancel your edit first" : "Cancel this email"}
                                >
                                  <X className="h-3 w-3" />
                                  Cancel
                                </button>
                              </>
                            )}
                            {(email.status === "failed" || email.status === "no_recipients") && (
                              <button
                                onClick={() => handleSendNow(email._id)}
                                disabled={actionLoading === email._id}
                                className="px-2.5 py-1 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/20 rounded-lg text-[10px] font-bold uppercase text-amber-400 transition-all disabled:opacity-50 flex items-center gap-1"
                                title="Retry sending"
                              >
                                <RefreshCw className="h-3 w-3" />
                                Retry
                              </button>
                            )}
                          </div>
                          {lockedReason && (
                            <p className="mt-1 text-[10px] text-slate-400">{lockedReason}</p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {!loading && emails.length > 0 && (historyHasMore || historyTotalCount > emails.length) && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
              <span className="text-xs text-slate-400">
                Showing {emails.length} of {historyTotalCount} campaigns
              </span>
              {historyHasMore && (
                <button
                  type="button"
                  onClick={handleLoadMoreEmails}
                  disabled={loadingMore}
                  className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white transition-all disabled:opacity-50"
                >
                  {loadingMore ? "Loading..." : "Load more history"}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Error Log Section for failed emails */}
        {emails.some((e) => e.errorLog && (e.status === "failed" || e.status === "no_recipients")) && (
          <div className="glass-card p-6 border border-red-500/10 bg-red-500/[0.02] space-y-4">
            <div className="flex items-center gap-2 border-b border-red-500/10 pb-3">
              <AlertTriangle className="h-5 w-5 text-red-400" />
              <h3 className="font-bold text-sm text-red-300">
                Error Logs
              </h3>
            </div>
            <div className="space-y-3">
              {emails
                .filter((e) => e.errorLog && (e.status === "failed" || e.status === "no_recipients"))
                .map((email) => (
                  <div
                    key={email._id}
                    className="bg-slate-950/40 border border-red-500/10 rounded-xl p-4 space-y-2"
                  >
                    <p className="text-xs font-bold text-red-300">
                      {email.subject}
                    </p>
                    <pre className="text-[10px] text-red-400/70 font-mono whitespace-pre-wrap break-all">
                      {email.errorLog}
                    </pre>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default EmailScheduler;
