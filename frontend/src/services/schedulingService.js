import api from "./api.js";
import { classifySchedulingError } from "../utils/scheduling.js";

function assertEventId(eventId) {
  if (!eventId || eventId === "undefined" || eventId === "null") {
    throw new Error("Invalid or missing event ID.");
  }
}

function assertReservationId(reservationId) {
  if (!reservationId || reservationId === "undefined" || reservationId === "null") {
    throw new Error("Invalid or missing reservation ID.");
  }
}

export const schedulingService = {
  async listReservations(eventId, { signal } = {}) {
    assertEventId(eventId);
    try {
      const response = await api.get(`/scheduling/event/${eventId}`, {
        signal,
        handleErrorLocally: true,
      });
      if (!response?.data?.success || !Array.isArray(response.data.reservations)) {
        throw new Error(response?.data?.message || "Failed to load reservations.");
      }
      return { ok: true, reservations: response.data.reservations };
    } catch (error) {
      if (signal?.aborted) return { ok: false, aborted: true };
      return {
        ok: false,
        error: classifySchedulingError(error, "Failed to load reservations."),
      };
    }
  },

  async createReservation(eventId, payload) {
    assertEventId(eventId);
    try {
      const response = await api.post(`/scheduling/event/${eventId}`, payload, {
        handleErrorLocally: true,
      });
      if (!response?.data?.success || !response.data.reservation) {
        throw new Error(response?.data?.message || "Failed to create reservation.");
      }
      return { ok: true, reservation: response.data.reservation };
    } catch (error) {
      return {
        ok: false,
        error: classifySchedulingError(error, "Failed to create reservation."),
      };
    }
  },

  async releaseReservation(eventId, reservationId) {
    assertEventId(eventId);
    assertReservationId(reservationId);
    try {
      const response = await api.delete(
        `/scheduling/event/${eventId}/${reservationId}`,
        { handleErrorLocally: true }
      );
      if (!response?.data?.success) {
        throw new Error(response?.data?.message || "Failed to release reservation.");
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: classifySchedulingError(error, "Failed to release reservation."),
      };
    }
  },
};

export default schedulingService;
