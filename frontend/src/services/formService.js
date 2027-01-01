import api from "./api.js";

const formService = {
  generateAiForm: async (eventId, prompt) => {
    const res = await api.post(`/forms/event/${eventId}/generate`, { prompt });
    return res.data;
  },

  saveForm: async (eventId, formData) => {
    const res = await api.post(`/forms/event/${eventId}`, formData);
    return res.data;
  },

  getEventForm: async (eventId) => {
    const res = await api.get(`/forms/event/${eventId}`);
    return res.data;
  },

  getFormById: async (formId) => {
    const res = await api.get(`/forms/${formId}`);
    return res.data;
  },

  submitFormResponse: async (formId, answers) => {
    const res = await api.post(`/forms/${formId}/respond`, { answers });
    return res.data;
  },

  getFormResponses: async (formId, page = 1, limit = 20) => {
    const res = await api.get(`/forms/${formId}/responses`, {
      params: { page, limit }
    });
    return res.data;
  },

  getFormAnalytics: async (formId, signal) => {
    const res = await api.get(`/forms/${formId}/analytics`, { signal });
    return res.data;
  },

  exportFormResponses: async (formId) => {
    const res = await api.get(`/forms/${formId}/export`, { responseType: "blob" });
    return {
      data: new Blob([res.data], { type: "text/csv" }),
      filename: `form-responses-${formId}.csv`
    };
  }
};

export default formService;
