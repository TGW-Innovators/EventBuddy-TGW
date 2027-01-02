import api from "./api.js";

const submissionService = {
  submitDeliverable: async (eventId, formData) => {
    const res = await api.post(`/submissions/event/${eventId}`, formData, {
      headers: { "Content-Type": "multipart/form-data" }
    });
    return res.data;
  },

  getMySubmissions: async (params = {}) => {
    const res = await api.get("/submissions/my-submissions", { params });
    return res.data;
  },

  getEventSubmissions: async (eventId) => {
    const res = await api.get(`/submissions/event/${eventId}`);
    return res.data;
  },

  updateSubmissionStatus: async (id, status) => {
    const res = await api.put(`/submissions/${id}/status`, { status });
    return res.data;
  },

  reScreenSubmission: async (id) => {
    const res = await api.post(`/submissions/${id}/re-screen`);
    return res.data;
  },

  batchScreenSubmissions: async (eventId) => {
    const res = await api.post(`/submissions/event/${eventId}/batch-screen`);
    return res.data;
  },

  generateAiShortlist: async (eventId, prompt, updateStatus) => {
    const res = await api.post(`/submissions/event/${eventId}/ai-shortlist`, {
      prompt,
      updateStatus
    });
    return res.data;
  },

  exportSubmissions: async (eventId, format) => {
    const mimeTypes = {
      csv: "text/csv",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      pdf: "application/pdf"
    };
    const res = await api.get(`/submissions/event/${eventId}/export/${format}`, {
      responseType: "blob"
    });
    return {
      data: new Blob([res.data], { type: mimeTypes[format] }),
      filename: `submissions-${eventId}.${format}`
    };
  }
};

export default submissionService;
