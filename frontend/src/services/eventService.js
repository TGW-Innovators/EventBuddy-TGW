import api from "./api.js";

const eventService = {
  getAllEvents: async (params = {}) => {
    const res = await api.get("/events", { params });
    return res.data;
  },

  getOrganizerEvents: async () => {
    const res = await api.get("/events/organizer");
    return res.data;
  },

  getEventById: async (id, config = {}) => {
    if (!id || id === "undefined" || id === "null") {
      throw new Error("Invalid or missing event ID.");
    }
    const res = await api.get(`/events/${id}`, config);
    return res.data;
  },

  createEvent: async (data) => {
    const res = await api.post("/events", data);
    return res.data;
  },

  updateEvent: async (id, data) => {
    if (!id || id === "undefined" || id === "null") {
      throw new Error("Invalid or missing event ID.");
    }
    const res = await api.put(`/events/${id}`, data);
    return res.data;
  },

  deleteEvent: async (id) => {
    if (!id || id === "undefined" || id === "null") {
      throw new Error("Invalid or missing event ID.");
    }
    const res = await api.delete(`/events/${id}`);
    return res.data;
  },

  updateEventStatus: async (id, status) => {
    if (!id || id === "undefined" || id === "null") {
      throw new Error("Invalid or missing event ID.");
    }
    const res = await api.put(`/events/${id}/status`, { status });
    return res.data;
  },

  aiGenerateIdea: async (topic, category) => {
    const res = await api.post("/events/ai-generate-idea", { topic, category });
    return res.data;
  }
};

/**
 * Load the required event before its optional tracks. Separate callbacks keep
 * a tracks failure from being treated as an event access failure.
 */
export async function loadEventDetails(id, { signal, onEvent, onEventError, onTracks, onTracksError }) {
  let data;
  try {
    data = await eventService.getEventById(id, { signal });
    if (!data?.success || !data.event) {
      throw new Error(data?.message || "Failed to fetch event details.");
    }
  } catch (error) {
    if (!signal.aborted) onEventError(error);
    return;
  }

  if (signal.aborted) return;
  onEvent(data.event);

  try {
    const response = await api.get(`/tracks/event/${id}`, { signal, handleErrorLocally: true });
    if (!response.data?.success || !Array.isArray(response.data.tracks)) {
      throw new Error("Failed to fetch challenge tracks.");
    }
    if (!signal.aborted) onTracks(response.data.tracks);
  } catch {
    if (!signal.aborted) onTracksError();
  }
}

export default eventService;
