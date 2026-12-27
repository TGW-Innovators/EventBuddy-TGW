import axios from "axios";
import { toast } from "react-hot-toast";
import { formatAiQuotaError } from "../utils/aiUsage.js";

const api = axios.create({
  baseURL: "/api",
  withCredentials: true,
});

// Request Interceptor: Inject JWT token into headers
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem("token");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

let isShowingRateLimitToast = false;

// Response Interceptor: Capture API errors and handle unauthorized states
api.interceptors.response.use(
  (response) => response,
  (error) => {
    // Optional public reads can render their own scoped error state.
    if (axios.isCancel(error) || error.config?.handleErrorLocally) {
      return Promise.reject(error);
    }
    const status = error.response ? error.response.status : null;
    const message = error.response?.data?.message || "An error occurred with our server connection.";

    if (status === 429) {
      if (!isShowingRateLimitToast) {
        isShowingRateLimitToast = true;
        toast.error(formatAiQuotaError(error, "Too many requests. Please wait a few moments."));
        setTimeout(() => {
          isShowingRateLimitToast = false;
        }, 5000);
      }
      return Promise.reject(error);
    }

    if (status === 401) {
      // Clear session data on expiration
      localStorage.removeItem("token");
      
      // Notify user and redirect
      toast.error("Session expired. Please log in again.");
      
      // Delay redirect to allow toast to render
      setTimeout(() => {
        window.location.href = "/login";
      }, 1000);
    } else {
      // Display toast warning for general operational errors
      toast.error(message);
    }

    return Promise.reject(error);
  }
);

export default api;
