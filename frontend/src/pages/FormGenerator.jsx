import React, { useState, useEffect } from "react";
import { useParams, Link } from "react-router-dom";
import api from "../services/api";
import { toast } from "react-hot-toast";
import {
  Sparkles, Plus, Trash2, Globe, FileSpreadsheet, Eye, Save, X, ArrowLeft,
  Settings, CheckCircle, ChevronDown, ChevronRight, Clipboard, HelpCircle
} from "lucide-react";

import FormActions from "./FormActions";
import FormAnalytics from "./FormAnalytics";
import { editableFields, formUpdate, validateFieldLabels, validateChoiceFieldOptions } from "./formEditing";

const FormGenerator = () => {
  const { id } = useParams();

  // States
  const [forms, setForms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  
  // AI Form Generation inputs
  const [formType, setFormType] = useState("registration");
  const [targetAudience, setTargetAudience] = useState("participants");
  const [prompt, setPrompt] = useState("");

  // Current Form Builder State
  const [formTitle, setFormTitle] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [fields, setFields] = useState([]);
  const [isPublished, setIsPublished] = useState(true);
  const [showLabelErrors, setShowLabelErrors] = useState(false);
  const [showOptionErrors, setShowOptionErrors] = useState(false);
  const labelValidation = validateFieldLabels(fields);
  const optionValidation = validateChoiceFieldOptions(fields);

  // Selected Form Analytics and Responses Table
  const [analyticsSelection, setAnalyticsSelection] = useState(null);
  const analyticsForm = analyticsSelection?.eventId === id
    ? forms.find((form) => form._id === analyticsSelection.formId)
    : null;
  const [activeFormResponses, setActiveFormResponses] = useState(null);
  const [responsesLoading, setResponsesLoading] = useState(false);
  const [exportingFormId, setExportingFormId] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [expandedResponseId, setExpandedResponseId] = useState(null);

  const fetchForms = async () => {
    try {
      setLoading(true);
      const res = await api.get(`/forms/event/${id}`);
      if (res.data && res.data.success) {
        setForms(res.data.forms);
      }
    } catch (err) {
      toast.error("Failed to load forms.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchForms();
  }, [id]);

  const handleGenerateForm = async (e) => {
    e.preventDefault();
    if (editing || !prompt.trim()) return;

    try {
      setGenerating(true);
      const res = await api.post(`/forms/event/${id}/generate`, {
        formType,
        targetAudience,
        prompt: prompt.trim()
      });

      if (res.data && res.data.success) {
        const struct = res.data.formStructure;
        setFormTitle(struct.title || "AI Generated Form");
        setFormDesc(struct.description || "AI Generated Description");
        setFields(struct.fields || []);
        toast.success("AI generated form blueprint! Review and refine below.");
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "AI form generation failed.");
    } finally {
      setGenerating(false);
    }
  };

  const handleAddField = () => {
    const newField = {
      label: "New Field",
      type: "text",
      options: [],
      required: false,
      placeholder: ""
    };
    setFields([...fields, newField]);
  };

  const handleRemoveField = (idx) => {
    setFields(fields.filter((_, i) => i !== idx));
  };

  const handleFieldChange = (idx, key, value) => {
    const updated = [...fields];
    updated[idx][key] = value;
    setFields(updated);
  };

  const handleAddOption = (fieldIdx, optVal) => {
    if (!optVal.trim()) return;
    const updated = [...fields];
    updated[fieldIdx].options.push(optVal.trim());
    setFields(updated);
  };

  const handleRemoveOption = (fieldIdx, optIdx) => {
    const updated = [...fields];
    updated[fieldIdx].options = updated[fieldIdx].options.filter((_, i) => i !== optIdx);
    setFields(updated);
  };

  const resetBuilder = () => {
    setEditing(null);
    setFormTitle("");
    setFormDesc("");
    setFields([]);
    setIsPublished(true);
    setShowLabelErrors(false);
    setShowOptionErrors(false);
  };

  const editForm = (form) => {
    setEditing(form);
    setFormTitle(form.title);
    setFormDesc(form.description || "");
    setFormType(form.formType);
    setTargetAudience(form.targetAudience);
    setFields(editableFields(form));
    setIsPublished(form.isPublished);
    setShowLabelErrors(false);
    setShowOptionErrors(false);
    document.getElementById("form-builder")?.scrollIntoView({ behavior: "smooth" });
  };

  const changePublication = async (form, archive = false) => {
    if (archive && !window.confirm(`Permanently archive "${form.title}"? Responses will remain available.`)) return;
    setSaving(true);
    try {
      if (archive) {
        await api.delete(`/forms/${form._id}`);
      } else {
        await api.patch(`/forms/${form._id}`, { isPublished: !form.isPublished, version: form.__v });
      }
      toast.success(archive ? "Form archived." : form.isPublished ? "Form closed." : "Form published.");
      await fetchForms();
    } catch (err) {
      toast.error(err.response?.data?.message || "Could not update this form.");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveForm = async () => {
    setShowLabelErrors(true);
    if (!formTitle.trim()) {
      toast.error("Form title is required.");
      return;
    }
    if (!labelValidation.valid) {
      toast.error(labelValidation.message);
      return;
    }
    setShowOptionErrors(true);
    if (!optionValidation.valid) {
      toast.error(optionValidation.message);
      return;
    }

    try {
      setSaving(true);
      const values = {
        title: formTitle.trim(),
        description: formDesc.trim(),
        formType,
        targetAudience,
        fields,
        isPublished
      };
      const res = editing
        ? await api.patch(`/forms/${editing._id}`, formUpdate(editing, values))
        : await api.post(`/forms/event/${id}`, values);

      if (res.data?.success) {
        toast.success(isPublished ? "Form published." : "Form saved and closed.");
        resetBuilder();
        setActiveFormResponses(null);
        fetchForms();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save form.");
    } finally {
      setSaving(false);
    }
  };

  const loadFormResponses = async (formId, page = 1, formDetails = {}) => {
    try {
      setResponsesLoading(true);
      const res = await api.get(`/forms/${formId}/responses`, {
        params: { page, limit: 20 }
      });

      if (res.data && res.data.success) {
        setActiveFormResponses((current) => ({
          formId,
          title: formDetails.title || current?.title || "Form",
          fields: formDetails.fields || current?.fields || [],
          list: res.data.responses,
          pagination: res.data.pagination || {
            currentPage: page,
            totalPages: 1,
            totalCount: res.data.totalCount ?? res.data.count ?? res.data.responses.length,
            limit: 20
          }
        }));
        setExpandedResponseId(null);
      }
    } catch (err) {
      toast.error("Failed to load form responses.");
    } finally {
      setResponsesLoading(false);
    }
  };

  const handleFetchResponses = async (form) => {
    if (activeFormResponses && activeFormResponses.formId === form._id) {
      setActiveFormResponses(null);
      return;
    }

    await loadFormResponses(form._id, 1, {
      title: form.title,
      fields: form.fields.map((field) => field.label)
    });
  };

  const handleResponsePageChange = (page) => {
    if (!activeFormResponses || responsesLoading) return;
    loadFormResponses(activeFormResponses.formId, page);
  };

  const handleExportResponses = async (formId) => {
    try {
      setExportingFormId(formId);
      const response = await api.get(`/forms/${formId}/export`, {
        responseType: "blob"
      });
      const blob = new Blob([response.data], {
        type: response.headers["content-type"] || "text/csv"
      });
      const downloadUrl = window.URL.createObjectURL(blob);
      const downloadLink = document.createElement("a");
      downloadLink.href = downloadUrl;
      downloadLink.download = `form-responses-${formId}.csv`;
      document.body.appendChild(downloadLink);
      downloadLink.click();
      downloadLink.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 1000);
    } catch (err) {
      toast.error("Failed to export form responses.");
    } finally {
      setExportingFormId(null);
    }
  };

  const handleCopyLink = (formId) => {
    const link = `${window.location.origin}/forms/${formId}`;
    navigator.clipboard.writeText(link);
    setCopiedId(formId);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white relative overflow-hidden py-12 px-4">
      {/* Glow Orbs */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-violet-600/5 rounded-full blur-[120px] pointer-events-none" />

      <div className="max-w-7xl mx-auto space-y-8 relative z-10">
        
        {/* Back Link */}
        <Link
          to={`/organizer`}
          className="flex items-center gap-1.5 text-slate-400 hover:text-white text-sm font-semibold transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Organizer Workspace</span>
        </Link>

        {/* Title */}
        <div>
          <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold uppercase tracking-wider">
            <Sparkles className="h-4 w-4" />
            <span>AI FORM AUTOMATION ENGINE</span>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight mt-1">AI Form Builder & Responses</h1>
        </div>

        {/* Two Column Layout: Left Generator inputs, Right Form Live Builder */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          
          {/* Col 1: AI Prompt Generator Form (span 5) */}
          <div className="lg:col-span-5 space-y-6">
            <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-5">
              <div className="flex items-center gap-2 border-b border-white/5 pb-3">
                <Sparkles className="h-5 w-5 text-emerald-400" />
                <h3 className="font-bold text-sm">AI Form Generator Inputs</h3>
              </div>

              <form onSubmit={handleGenerateForm} className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Form Category</label>
                    <select
                      value={formType}
                      onChange={(e) => setFormType(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    >
                      <option value="registration">Registration Form</option>
                      <option value="mentor">Mentor Registration</option>
                      <option value="feedback">Feedback Collection</option>
                      <option value="custom">Custom Form</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Target Audience</label>
                    <select
                      value={targetAudience}
                      onChange={(e) => setTargetAudience(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    >
                      <option value="participants">Participants</option>
                      <option value="mentors">Mentors</option>
                      <option value="judges">Judges</option>
                      <option value="public">General Public</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Key Information Needed *</label>
                  <textarea
                    rows={4}
                    required
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="e.g. Ask for hacker name, email, GitHub profile URL, experience level (Beginner/Intermediate/Expert), T-Shirt size, and food dietary requirements."
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-xs text-white placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <button
                  type="submit"
                  disabled={generating || !!editing}
                  className="w-full py-3 bg-gradient-to-r from-violet-600 to-emerald-500 hover:opacity-95 text-white font-bold rounded-xl text-xs uppercase tracking-wider disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-md shadow-violet-600/10"
                >
                  {generating ? (
                    <>
                      <Sparkles className="h-4 w-4 animate-spin" />
                      <span>Generating form blueprint...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      <span>Generate Form with AI</span>
                    </>
                  )}
                </button>
              </form>
            </div>
          </div>

          {/* Col 2: Live Builder Preview (span 7) */}
          <div className="lg:col-span-7 space-y-6">
            <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-6">
              <div className="flex justify-between items-center border-b border-white/5 pb-3">
                <div className="flex items-center gap-2">
                  <Settings className="h-5 w-5 text-violet-400" />
                  <h3 id="form-builder" className="font-bold text-sm">{editing ? "Edit form" : "Interactive Live Form Builder"}</h3>
                  {editing && <button type="button" onClick={resetBuilder} disabled={saving}>Cancel edit</button>}
                </div>
                {!editing?.fieldsLocked && (fields.length > 0 || editing) && (
                  <button
                    onClick={handleAddField}
                    className="px-3 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-[10px] font-bold uppercase flex items-center gap-1 transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Field
                  </button>
                )}
              </div>

              {fields.length === 0 && !editing ? (
                <div className="text-center py-20 border border-dashed border-white/10 rounded-2xl">
                  <HelpCircle className="h-10 w-10 text-slate-600 mx-auto mb-3" />
                  <p className="text-xs text-slate-400">Use the AI form inputs panel on the left to generate fields, or start from scratch.</p>
                  <button
                    onClick={() => {
                      setFormTitle("Custom Feedback Form");
                      setFormDesc("Please provide your comments about the hackathon workspace.");
                      setFields([{ label: "Your Full Name", type: "text", required: true, placeholder: "e.g. John Doe" }]);
                    }}
                    className="mt-4 px-4 py-2 bg-slate-900 hover:bg-slate-800 border border-white/10 rounded-xl text-xs font-bold uppercase transition-colors"
                  >
                    Build Form Manually
                  </button>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Form Title & Desc Inputs */}
                  <div className="grid grid-cols-1 gap-4 bg-slate-950/40 p-4 border border-white/5 rounded-xl">
                    <div className="space-y-1.5">
                      <label className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Form Title</label>
                      <input
                        type="text"
                        value={formTitle}
                        onChange={(e) => setFormTitle(e.target.value)}
                        className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Form Description</label>
                      <textarea
                        rows={2}
                        value={formDesc}
                        onChange={(e) => setFormDesc(e.target.value)}
                        className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Fields list */}
                  {editing?.fieldsLocked && <p className="text-xs text-slate-300">Questions are locked to preserve submitted answers. You can still edit the title and description.</p>}
                  <fieldset disabled={editing?.fieldsLocked} className="space-y-4 max-h-[350px] overflow-y-auto pr-1">
                    {fields.map((field, fieldIdx) => (
                      <div key={fieldIdx} className="bg-slate-950/40 border border-white/5 rounded-xl p-4 space-y-3 relative group">
                        {/* Remove Field */}
                        <button
                          onClick={() => handleRemoveField(fieldIdx)}
                          className="absolute top-4 right-4 text-red-400 hover:text-red-300 opacity-50 group-hover:opacity-100 transition-opacity"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>

                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <label className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Field Label</label>
                            <input
                              type="text"
                              value={field.label}
                              onChange={(e) => handleFieldChange(fieldIdx, "label", e.target.value)}
                              aria-invalid={showLabelErrors && labelValidation.invalidIndices.includes(fieldIdx)}
                              aria-describedby={showLabelErrors && labelValidation.invalidIndices.includes(fieldIdx) ? "field-label-error" : undefined}
                              className={`w-full bg-slate-950 border rounded-xl px-3 py-2 text-xs font-bold text-slate-200 focus:outline-none ${showLabelErrors && labelValidation.invalidIndices.includes(fieldIdx) ? "border-red-500" : "border-white/10"}`}
                            />
                          </div>

                          <div className="space-y-1.5">
                            <label className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Field Type</label>
                            <select
                              value={field.type}
                              onChange={(e) => handleFieldChange(fieldIdx, "type", e.target.value)}
                              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                            >
                              <option value="text">Text Input</option>
                              <option value="email">Email Input</option>
                              <option value="dropdown">Dropdown Options</option>
                              <option value="checkbox">Checkbox (Multiple)</option>
                              <option value="radio">Radio Buttons (Single)</option>
                              <option value="textarea">Long Textarea</option>
                            </select>
                          </div>
                        </div>

                        {/* Options Input for Selects/Radios/Checkboxes */}
                        {["dropdown", "checkbox", "radio"].includes(field.type) && (
                          <div className="border-t border-white/5 pt-3 space-y-2">
                            <label className="text-[9px] font-bold uppercase tracking-wider text-slate-500 block">Configure Options</label>
                            <div className="flex gap-1.5">
                              <input
                                type="text"
                                id={`new-opt-${fieldIdx}`}
                                placeholder="Add Option..."
                                aria-invalid={showOptionErrors && Boolean(optionValidation.errors[fieldIdx])}
                                aria-describedby={showOptionErrors && optionValidation.errors[fieldIdx] ? 'field-options-error-' + fieldIdx : undefined}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleAddOption(fieldIdx, e.target.value);
                                    e.target.value = "";
                                  }
                                }}
                                className="flex-1 bg-slate-950 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const el = document.getElementById(`new-opt-${fieldIdx}`);
                                  handleAddOption(fieldIdx, el.value);
                                  el.value = "";
                                }}
                                className="px-2.5 py-1.5 bg-slate-900 border border-white/10 rounded-lg text-xs font-semibold"
                              >
                                Add
                              </button>
                            </div>

                            {showOptionErrors && optionValidation.errors[fieldIdx] && (
                              <p id={'field-options-error-' + fieldIdx} role="alert" className="text-[11px] text-red-400">
                                {optionValidation.errors[fieldIdx]}
                              </p>
                            )}

                            {/* Options List */}
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {field.options.map((opt, optIdx) => (
                                <span key={optIdx} className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/5 border border-white/10 text-[10px] text-slate-300">
                                  <span>{opt}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveOption(fieldIdx, optIdx)}
                                    className="text-slate-500 hover:text-red-400"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-3 border-t border-white/5 pt-3">
                          <div className="space-y-1.5">
                            <label className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Placeholder</label>
                            <input
                              type="text"
                              value={field.placeholder || ""}
                              onChange={(e) => handleFieldChange(fieldIdx, "placeholder", e.target.value)}
                              placeholder="Helper hint text..."
                              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none"
                            />
                          </div>

                          <div className="flex items-center gap-2 mt-4">
                            <input
                              type="checkbox"
                              checked={field.required}
                              onChange={(e) => handleFieldChange(fieldIdx, "required", e.target.checked)}
                              id={`req-check-${fieldIdx}`}
                              className="rounded border-white/10 bg-slate-950 text-emerald-500 focus:ring-0 cursor-pointer"
                            />
                            <label htmlFor={`req-check-${fieldIdx}`} className="text-xs text-slate-400 cursor-pointer">
                              Mark Required
                            </label>
                          </div>
                        </div>
                      </div>
                    ))}
                  </fieldset>

                  {showLabelErrors && !labelValidation.valid && (
                    <p id="field-label-error" role="alert" className="text-xs text-red-400">{labelValidation.message}</p>
                  )}

                  {/* Builder Save actions */}
                  <div className="flex justify-between items-center border-t border-white/5 pt-4">
                    <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-400">
                      <input
                        type="checkbox"
                        checked={isPublished}
                        onChange={(e) => setIsPublished(e.target.checked)}
                        className="rounded border-white/10 bg-slate-950 text-emerald-500 focus:ring-0 cursor-pointer"
                      />
                      <span>Accept submissions</span>
                    </label>

                    <button
                      onClick={handleSaveForm}
                      disabled={saving}
                      className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white font-bold rounded-xl text-xs uppercase tracking-wider disabled:opacity-50 flex items-center gap-1.5"
                    >
                      <Save className="h-4 w-4" />
                      <span>{saving ? "Saving..." : editing ? "Save changes" : isPublished ? "Save and publish" : "Save draft"}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Existing Forms Table */}
        <div className="glass-card p-6 border border-white/5 bg-white/[0.01] space-y-4">
          <h3 className="font-bold text-slate-200 text-sm">Deployments Inventory ({forms.length})</h3>

          {forms.length === 0 ? (
            <p className="text-xs text-slate-500 italic py-4 text-center">No forms saved yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-white/10 text-slate-400 font-bold">
                    <th className="pb-3">Form Title</th>
                    <th className="pb-3">Category</th>
                    <th className="pb-3">Target</th>
                    <th className="pb-3">Fields Count</th>
                    <th className="pb-3">Visibility</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {forms.map((f) => (
                    <tr key={f._id} className="hover:bg-white/[0.02]">
                      <td className="py-3.5 font-bold text-slate-200">{f.title}</td>
                      <td className="py-3.5 capitalize text-slate-400">{f.formType}</td>
                      <td className="py-3.5 capitalize text-slate-400">{f.targetAudience}</td>
                      <td className="py-3.5 font-mono">{f.fields?.length || 0} fields</td>
                      <td className="py-3.5">
                        <span className={`px-2 py-0.5 rounded-full font-bold text-[9px] uppercase tracking-wider ${
                          f.isPublished
                            ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                            : "bg-slate-500/10 text-slate-400 border border-slate-500/20"
                        }`}>
                          {f.archivedAt ? "Archived" : f.isPublished ? "Published" : "Closed / draft"}
                        </span>
                      </td>
                      <td className="py-3.5 text-right space-x-2">
                        <FormActions form={f} disabled={saving || generating || !!editing}
                          onEdit={editForm} onPublish={changePublication}
                          onArchive={(form) => changePublication(form, true)} />
                        {f.isPublished && !f.archivedAt && <>
                        <button
                          onClick={() => handleCopyLink(f._id)}
                          className="p-1 bg-white/5 hover:bg-white/10 rounded border border-white/10"
                          title="Copy Shareable Link"
                        >
                          {copiedId === f._id ? <CheckCircle className="h-3.5 w-3.5 text-emerald-400" /> : <Clipboard className="h-3.5 w-3.5" />}
                        </button>
                        <a
                          href={`/forms/${f._id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-block p-1 bg-white/5 hover:bg-white/10 rounded border border-white/10 text-slate-300 hover:text-white"
                          title="View Public Link"
                        >
                          <Globe className="h-3.5 w-3.5" />
                        </a>
                        </>}
                        <button
                          onClick={() => handleFetchResponses(f)}
                          className={`px-2 py-1 rounded border text-[10px] font-bold uppercase transition-all ${
                            activeFormResponses && activeFormResponses.formId === f._id
                              ? "bg-violet-600 border-violet-500 text-white"
                              : "bg-white/5 border-white/10 hover:bg-white/10 text-slate-300 hover:text-white"
                          }`}
                        >
                          Responses
                        </button>
                        <button type="button"
                          id={`analytics-trigger-${f._id}`}
                          aria-label={`Response analytics for ${f.title}`}
                          aria-expanded={analyticsForm?._id === f._id}
                          aria-controls={analyticsForm?._id === f._id ? "form-analytics" : undefined}
                          onClick={() => setAnalyticsSelection(analyticsForm?._id === f._id
                            ? null : { eventId: id, formId: f._id })}
                          className={`px-2 py-1 rounded border text-[10px] font-bold uppercase transition-all ${
                            analyticsForm?._id === f._id
                              ? "bg-violet-600 border-violet-500 text-white"
                              : "bg-white/5 border-white/10 hover:bg-white/10 text-slate-300 hover:text-white"
                          }`}
                        >
                          Analytics
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {analyticsForm && (
          <FormAnalytics key={`${analyticsForm._id}:${analyticsForm.__v}`} form={analyticsForm} onClose={() => {
            setAnalyticsSelection(null);
            document.getElementById(`analytics-trigger-${analyticsForm._id}`)?.focus();
          }} />
        )}

        {/* Selected Form Responses Nested Section */}
        {activeFormResponses && (
          <div className="glass-card p-6 border border-white/5 bg-slate-900/40 space-y-4 animate-in slide-in-from-bottom duration-200">
            <div className="flex justify-between items-center border-b border-white/5 pb-3">
              <div>
                <h4 className="font-bold text-slate-200 text-sm">Response Entries: {activeFormResponses.title}</h4>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Found {activeFormResponses.pagination?.totalCount ?? activeFormResponses.list?.length ?? 0} total reply submission(s).
                </p>
              </div>

              {activeFormResponses.pagination?.totalCount > 0 && (
                <button
                  type="button"
                  onClick={() => handleExportResponses(activeFormResponses.formId)}
                  disabled={exportingFormId === activeFormResponses.formId}
                  className="px-3.5 py-1.5 bg-slate-900 border border-white/15 rounded-xl text-[10px] font-bold uppercase tracking-wider hover:bg-slate-800 transition-colors flex items-center gap-1.5 disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
                  <span>{exportingFormId === activeFormResponses.formId ? "Preparing CSV..." : "Download Responses CSV"}</span>
                </button>
              )}
            </div>

            {activeFormResponses.list?.length === 0 ? (
              <p className="text-xs text-slate-500 italic py-4 text-center">
                {activeFormResponses.pagination?.totalCount > 0
                  ? "No responses on this page."
                  : "No replies submitted to this form deployment yet."}
              </p>
            ) : (
              <div className="overflow-x-auto max-h-[300px] overflow-y-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-white/10 text-slate-400 font-bold">
                      <th className="pb-3">#</th>
                      <th className="pb-3">Respondent Email</th>
                      <th className="pb-3">Submitted At</th>
                      <th className="pb-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-mono text-[11px]">
                    {activeFormResponses.list.map((resp, index) => {
                      const emailKey = Object.keys(resp.answers).find(k => k.toLowerCase().includes("email"));
                      const email = emailKey ? resp.answers[emailKey] : "N/A";
                      const isExpanded = expandedResponseId === resp._id;
                      
                      return (
                        <React.Fragment key={resp._id}>
                          <tr className="hover:bg-white/[0.01]">
                            <td className="py-2.5 text-slate-300">
                              {((activeFormResponses.pagination?.currentPage || 1) - 1) *
                                (activeFormResponses.pagination?.limit || 20) + index + 1}
                            </td>
                            <td className="py-2.5 text-slate-300">{email}</td>
                            <td className="py-2.5 text-slate-500">{new Date(resp.submittedAt).toLocaleString()}</td>
                            <td className="py-2.5 text-right">
                              <button
                                onClick={() => setExpandedResponseId(isExpanded ? null : resp._id)}
                                className="px-2 py-1 bg-white/5 hover:bg-white/10 rounded border border-white/10 text-[10px] font-bold uppercase transition-colors"
                              >
                                View
                              </button>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-white/[0.02]">
                              <td colSpan="4" className="p-4">
                                <div className="grid grid-cols-2 gap-4">
                                  {Object.entries(resp.answers).map(([key, value], idx) => (
                                    <div key={idx} className="space-y-1">
                                      <div className="text-[10px] text-slate-500 uppercase tracking-wider font-bold">{key}</div>
                                      <div className="text-xs text-slate-200">
                                        {Array.isArray(value) ? value.join(", ") : String(value || "-")}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {activeFormResponses.pagination && activeFormResponses.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-white/5 pt-4">
                <button
                  type="button"
                  onClick={() => handleResponsePageChange(activeFormResponses.pagination.currentPage - 1)}
                  disabled={responsesLoading || activeFormResponses.pagination.currentPage <= 1}
                  className="px-3 py-1.5 rounded-lg border border-white/10 bg-white/5 text-xs font-semibold text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/10"
                >
                  Previous
                </button>
                <span className="text-[10px] text-slate-400">
                  Page {activeFormResponses.pagination.currentPage} of {activeFormResponses.pagination.totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => handleResponsePageChange(activeFormResponses.pagination.currentPage + 1)}
                  disabled={responsesLoading || activeFormResponses.pagination.currentPage >= activeFormResponses.pagination.totalPages}
                  className="px-3 py-1.5 rounded-lg border border-white/10 bg-white/5 text-xs font-semibold text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/10"
                >
                  Next
                </button>
              </div>
            )}
            {responsesLoading && (
              <p className="text-[10px] text-slate-500 text-center">Loading responses...</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default FormGenerator;
