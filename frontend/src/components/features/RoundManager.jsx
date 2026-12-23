import React, { useState, useEffect } from "react";
import api from "../../services/api";
import { toast } from "react-hot-toast";
import { Plus, Trash2, Edit3, CheckCircle, Clock, AlertTriangle, Save, X, SlidersHorizontal } from "lucide-react";
import StatusBadge from "../ui/StatusBadge";
import RoundRubricEditor from "./RoundRubricEditor";
import { formatRoundDateInputs, resolveRoundDateInputs } from "../../utils/roundDateInputs";
import {
  calculateRoundRubricTotalWeight,
  cloneRoundRubrics,
  mapRoundRubricServerErrors,
  serializeRoundRubricsPayload,
  validateRoundRubrics,
} from "../../utils/roundRubrics";

const ROUND_TYPES = ["online", "offline", "hybrid", "shortlist", "finals", "other"];
const ROUND_STATUSES = ["upcoming", "active", "completed", "cancelled"];

const RoundCard = ({ round, onEdit, onDelete, isOrganizer }) => {
  const typeColors = {
    online: "text-emerald-400 border-emerald-500/20 bg-emerald-500/5",
    offline: "text-amber-400 border-amber-500/20 bg-amber-500/5",
    hybrid: "text-blue-400 border-blue-500/20 bg-blue-500/5",
    shortlist: "text-violet-400 border-violet-500/20 bg-violet-500/5",
    finals: "text-yellow-400 border-yellow-500/20 bg-yellow-500/5",
    other: "text-slate-400 border-slate-500/20 bg-slate-500/5",
  };

  const formatDate = (d) =>
    d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "TBD";

  return (
    <div className="glass-card border border-white/10 p-5 hover:border-white/20 transition-all duration-200">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-black text-slate-500 font-mono">#{round.order}</span>
          <h4 className="text-sm font-bold text-white">{round.name}</h4>
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${typeColors[round.roundType] || typeColors.other}`}>
            {round.roundType}
          </span>
          <StatusBadge status={round.status} />
        </div>
      </div>

      {round.description && (
        <p className="text-xs text-slate-400 leading-relaxed mb-3">{round.description}</p>
      )}

      <div className="flex flex-wrap gap-4 text-[10px] text-slate-500 font-mono mb-4 border-t border-white/5 pt-3">
        <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> Start: {formatDate(round.startDate)}</span>
        <span className="flex items-center gap-1"><CheckCircle className="h-3 w-3" /> End: {formatDate(round.endDate)}</span>
        {round.submissionDeadline && (
          <span className="flex items-center gap-1 text-amber-500"><AlertTriangle className="h-3 w-3" /> Deadline: {formatDate(round.submissionDeadline)}</span>
        )}
      </div>

      {Array.isArray(round.rubrics) && round.rubrics.length > 0 ? (
        <div className="mb-4 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-cyan-300">
              <SlidersHorizontal className="h-3 w-3" />
              Custom Rubric ({round.rubrics.length}{" "}
              {round.rubrics.length === 1 ? "criterion" : "criteria"})
            </span>
            <span className="font-mono font-semibold text-emerald-300">
              {calculateRoundRubricTotalWeight(round.rubrics)}% total
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {round.rubrics.map((criterion, idx) => (
              <span
                key={`${criterion.name}-${idx}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-white/10 bg-slate-900/70 text-[11px] text-slate-200"
              >
                <span className="font-medium">{criterion.name}</span>
                <span className="text-cyan-300 font-mono">{criterion.weight}%</span>
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div className="mb-4">
          <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-white/10 bg-white/[0.02] text-[10px] font-medium text-slate-400">
            Rubric: Event / Default Fallback
          </span>
        </div>
      )}

      {isOrganizer && (
        <div className="flex gap-2">
          <button
            onClick={() => onEdit(round)}
            className="p-1.5 bg-white/[0.03] hover:bg-white/[0.08] border border-white/10 rounded-lg text-slate-300 hover:text-white transition-all"
            title="Edit round"
          >
            <Edit3 className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => onDelete(round._id)}
            className="p-1.5 bg-red-500/5 hover:bg-red-500/15 border border-red-500/20 rounded-lg text-red-400 hover:text-red-300 transition-all"
            title="Delete round"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};

const RoundForm = ({
  initial,
  onSave,
  onCancel,
  saving,
  serverErrors = {},
  onClearServerErrors,
}) => {
  const [form, setForm] = useState(() =>
    initial
      ? {
          ...initial,
          ...formatRoundDateInputs(initial),
          rubrics: cloneRoundRubrics(initial.rubrics || []),
        }
      : {
          name: "",
          description: "",
          roundType: "online",
          order: 1,
          startDate: "",
          endDate: "",
          submissionDeadline: "",
          maxParticipants: "",
          status: "upcoming",
          isPublic: true,
          rubrics: [],
        }
  );
  const [rubricErrors, setRubricErrors] = useState({});
  const [hasSubmitted, setHasSubmitted] = useState(false);

  useEffect(() => {
    if (serverErrors && Object.keys(serverErrors).length > 0) {
      setRubricErrors(serverErrors);
      setHasSubmitted(true);
    }
  }, [serverErrors]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setForm((prev) => ({ ...prev, [name]: type === "checkbox" ? checked : value }));
  };

  const handleRubricsChange = (nextRubrics) => {
    setForm((prev) => ({ ...prev, rubrics: nextRubrics }));
    if (onClearServerErrors) onClearServerErrors();
    if (hasSubmitted || Object.keys(rubricErrors).length > 0) {
      const validation = validateRoundRubrics(nextRubrics);
      setRubricErrors(validation.errorsByField);
    }
  };

  const handleSubmit = () => {
    setHasSubmitted(true);
    const validation = validateRoundRubrics(form.rubrics || []);
    setRubricErrors(validation.errorsByField);
    if (!validation.valid) {
      toast.error(
        validation.fieldErrorsList[0]?.message ||
          "Please fix the round rubric errors before saving."
      );
      return;
    }

    onSave({
      ...form,
      rubrics: serializeRoundRubricsPayload(form.rubrics || []),
    });
  };

  return (
    <div className="glass-card border border-primary/20 p-5 space-y-4">
      <h4 className="text-sm font-extrabold text-white">{initial ? "Edit Round" : "New Round"}</h4>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Round Name *</label>
          <input name="name" value={form.name} onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
            placeholder="e.g. Online Qualifier Round" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Round Type</label>
          <select name="roundType" value={form.roundType} onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50">
            {ROUND_TYPES.map(t => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Order (Position)</label>
          <input name="order" type="number" min="1" value={form.order} onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Status</label>
          <select name="status" value={form.status} onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50">
            {ROUND_STATUSES.map(s => <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Start Date</label>
          <input name="startDate" type="datetime-local" value={form.startDate || ""} onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">End Date</label>
          <input name="endDate" type="datetime-local" value={form.endDate || ""} onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Submission Deadline</label>
          <input name="submissionDeadline" type="datetime-local" value={form.submissionDeadline || ""} onChange={handleChange}
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Max Participants</label>
          <input name="maxParticipants" type="number" value={form.maxParticipants || ""} onChange={handleChange}
            placeholder="Leave blank for unlimited"
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50" />
        </div>
      </div>

      <div className="space-y-1">
        <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Description</label>
        <textarea name="description" value={form.description} onChange={handleChange} rows={2}
          placeholder="Brief description of this round's requirements..."
          className="w-full rounded-xl bg-slate-900 border border-white/10 px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50 resize-none" />
      </div>

      <RoundRubricEditor
        rubrics={form.rubrics}
        onChange={handleRubricsChange}
        errors={rubricErrors}
        disabled={saving}
      />

      <div className="flex gap-3 pt-2">
        <button onClick={handleSubmit} disabled={saving}
          className="btn-primary px-5 py-2 text-xs font-bold flex items-center gap-1.5">
          <Save className="h-3.5 w-3.5" />
          <span>{saving ? "Saving..." : "Save Round"}</span>
        </button>
        <button onClick={onCancel}
          className="px-5 py-2 bg-white/[0.03] hover:bg-white/[0.07] border border-white/10 rounded-xl text-xs font-bold text-slate-300 hover:text-white transition-all flex items-center gap-1.5">
          <X className="h-3.5 w-3.5" />
          <span>Cancel</span>
        </button>
      </div>
    </div>
  );
};

const RoundManager = ({ eventId, isOrganizer = false }) => {
  const [rounds, setRounds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingRound, setEditingRound] = useState(null);
  const [saving, setSaving] = useState(false);
  const [serverRubricErrors, setServerRubricErrors] = useState({});

  const fetchRounds = async () => {
    if (!eventId || eventId === "undefined") {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get(`/rounds/event/${eventId}`);
      if (res.data?.success) setRounds(res.data.rounds);
    } catch (_) {}
    setLoading(false);
  };

  useEffect(() => {
    if (eventId && eventId !== "undefined") fetchRounds();
    else setLoading(false);
  }, [eventId]);

  const handleSave = async (formData) => {
    if (!isOrganizer) return;
    if (!formData.name?.trim()) {
      toast.error("Round name is required.");
      return;
    }
    const resolvedDates = resolveRoundDateInputs(formData, editingRound || {});
    if (
      Object.values(resolvedDates).some(
        (date) => date && Number.isNaN(date.getTime())
      )
    ) {
      toast.error("Please enter valid round dates and times.");
      return;
    }
    const { startDate, endDate, submissionDeadline } = resolvedDates;
    if (startDate && endDate && startDate >= endDate) {
      toast.error("Round start date must be earlier than end date.");
      return;
    }
    if (submissionDeadline && endDate && submissionDeadline > endDate) {
      toast.error("Submission deadline must be at or before the round end date.");
      return;
    }
    const rubricValidation = validateRoundRubrics(formData.rubrics || []);
    if (!rubricValidation.valid) {
      setServerRubricErrors(rubricValidation.errorsByField);
      toast.error(
        rubricValidation.fieldErrorsList[0]?.message ||
          "Please fix the round rubric errors before saving."
      );
      return;
    }

    const payload = {
      ...formData,
      rubrics: serializeRoundRubricsPayload(formData.rubrics || []),
      startDate: startDate ? startDate.toISOString() : null,
      endDate: endDate ? endDate.toISOString() : null,
      submissionDeadline: submissionDeadline ? submissionDeadline.toISOString() : null,
    };
    setServerRubricErrors({});
    setSaving(true);
    try {
      if (editingRound) {
        const res = await api.put(`/rounds/${editingRound._id}`, payload);
        if (res.data?.success) {
          toast.success("Round updated successfully.");
          setRounds((prev) => prev.map((r) => r._id === editingRound._id ? res.data.round : r));
        }
      } else {
        const res = await api.post(`/rounds/event/${eventId}`, payload);
        if (res.data?.success) {
          toast.success("Round created successfully.");
          setRounds((prev) => [...prev, res.data.round].sort((a, b) => a.order - b.order));
        }
      }
      setShowForm(false);
      setEditingRound(null);
      setServerRubricErrors({});
    } catch (err) {
      const mappedErrors = mapRoundRubricServerErrors(err.response?.data);
      if (Object.keys(mappedErrors).length > 0) {
        setServerRubricErrors(mappedErrors);
      }
      toast.error(err.response?.data?.message || "Failed to save round.");
    }
    setSaving(false);
  };

  const handleDelete = async (roundId) => {
    if (!isOrganizer) return;
    if (!window.confirm("Delete this round?")) return;
    try {
      await api.delete(`/rounds/${roundId}`);
      toast.success("Round deleted.");
      setRounds((prev) => prev.filter((r) => r._id !== roundId));
    } catch (err) {
      toast.error("Failed to delete round.");
    }
  };

  const handleEdit = (round) => {
    if (!isOrganizer) return;
    setEditingRound(round);
    setServerRubricErrors({});
    setShowForm(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-extrabold text-white">Event Rounds</h3>
          <p className="text-xs text-slate-500 mt-0.5">Structure your event into multiple phases (Online → Shortlist → Finals)</p>
        </div>
        {!showForm && isOrganizer && (
          <button
            onClick={() => { setEditingRound(null); setServerRubricErrors({}); setShowForm(true); }}
            className="btn-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Round</span>
          </button>
        )}
      </div>

      {showForm && isOrganizer && (
        <RoundForm
          key={editingRound?._id || "new"}
          initial={editingRound}
          onSave={handleSave}
          onCancel={() => {
            setShowForm(false);
            setEditingRound(null);
            setServerRubricErrors({});
          }}
          saving={saving}
          serverErrors={serverRubricErrors}
          onClearServerErrors={() => setServerRubricErrors({})}
        />
      )}

      {loading ? (
        <div className="flex justify-center py-8">
          <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      ) : rounds.length === 0 ? (
        <div className="border border-dashed border-white/10 rounded-xl p-8 text-center bg-white/[0.01]">
          <p className="text-xs text-slate-500">No rounds defined yet.{isOrganizer ? " Add your first round to structure the event timeline." : ""}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {rounds.map((round) => (
            <RoundCard key={round._id} round={round} onEdit={handleEdit} onDelete={handleDelete} isOrganizer={isOrganizer} />
          ))}
        </div>
      )}
    </div>
  );
};

export default RoundManager;
