import React from "react";

export default function FormActions({ form, disabled, onEdit, onPublish, onArchive }) {
  if (form.archivedAt) return null;

  return (
    <>
      <button type="button" disabled={disabled} className="text-violet-300 hover:underline"
        onClick={() => onEdit(form)}>Edit</button>
      <button type="button" disabled={disabled} className="text-slate-200 hover:underline"
        onClick={() => onPublish(form)}>{form.isPublished ? "Close" : "Publish"}</button>
      <button type="button" disabled={disabled} className="text-rose-300 hover:underline"
        onClick={() => onArchive(form)}>Archive</button>
    </>
  );
}
