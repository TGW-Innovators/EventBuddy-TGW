import React, { createContext, useState, useEffect, useRef, useCallback } from "react";
import api from "../services/api";
import { updateSocketAuth, disconnectSocket } from "../services/socket";

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem("token"));
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const inFlightLoadRef = useRef(null);

  // Action: Log out user session
  const logout = useCallback(() => {
    localStorage.removeItem("token");
    delete api.defaults.headers.common["Authorization"];
    disconnectSocket();
    setToken(null);
    setUser(null);
    setIsAuthenticated(false);
    setLoading(false);
  }, []);

  // Load user details if token exists on application mount or OAuth token handoff
  const loadUser = useCallback(async () => {
    const activeToken = localStorage.getItem("token");
    if (!activeToken) {
      setUser(null);
      setIsAuthenticated(false);
      setToken(null);
      setLoading(false);
      return { success: false };
    }

    if (inFlightLoadRef.current) {
      return inFlightLoadRef.current;
    }

    setLoading(true);
    const requestPromise = (async () => {
      try {
        api.defaults.headers.common["Authorization"] = `Bearer ${activeToken}`;
        const res = await api.get("/auth/me");
        if (res.data && res.data.success) {
          setUser(res.data.user);
          setIsAuthenticated(true);
          setToken(activeToken);
          return { success: true, user: res.data.user };
        }
        logout();
        return { success: false };
      } catch (err) {
        console.error("Auth session recovery failed:", err);
        if (err.response?.status === 401) {
          logout();
        }
        return { success: false };
      } finally {
        inFlightLoadRef.current = null;
        setLoading(false);
      }
    })();

    inFlightLoadRef.current = requestPromise;
    return requestPromise;
  }, [logout]);

  useEffect(() => {
    loadUser();
  }, []);

  // Synchronize Socket.IO client authorization with active auth token
  useEffect(() => {
    if (token) {
      updateSocketAuth(token);
    } else {
      disconnectSocket();
    }
  }, [token]);

  // Action: Log in user
  const login = async (email, password) => {
    setLoading(true);
    try {
      const res = await api.post("/auth/login", { email, password });
      
      if (res.data && res.data.success && res.data.token) {
        const receivedToken = res.data.token;
        localStorage.setItem("token", receivedToken);
        api.defaults.headers.common["Authorization"] = `Bearer ${receivedToken}`;
        setToken(receivedToken);
        setUser(res.data.user);
        setIsAuthenticated(true);
        setLoading(false);
        return { success: true, user: res.data.user };
      }
      
      setLoading(false);
      return { success: false, message: "Login failed." };
    } catch (err) {
      setLoading(false);
      // If login failed because verification is required
      if (err.response?.data?.requiresVerification) {
        return {
          success: false,
          requiresVerification: true,
          userId: err.response.data.userId,
          message: err.response.data.message
        };
      }
      return { 
        success: false, 
        message: err.response?.data?.message || "Invalid credentials." 
      };
    }
  };

  // Action: Register user
  const register = async (name, email, password, phone, role) => {
    setLoading(true);
    try {
      const res = await api.post("/auth/register", {
        name,
        email,
        password,
        phone: phone || undefined,
        role,
      });

      setLoading(false);
      if (res.data && res.data.success) {
        return { success: true, userId: res.data.userId, message: res.data.message };
      }
      return { success: false, message: "Registration failed." };
    } catch (err) {
      setLoading(false);
      return {
        success: false,
        message: err.response?.data?.message || "Registration failed."
      };
    }
  };

  // Action: Verify registration OTP
  const verifyOtp = async (userId, otp) => {
    setLoading(true);
    try {
      const res = await api.post("/auth/verify-otp", { userId, otp });
      if (res.data && res.data.success && res.data.token) {
        const receivedToken = res.data.token;
        localStorage.setItem("token", receivedToken);
        api.defaults.headers.common["Authorization"] = `Bearer ${receivedToken}`;
        setToken(receivedToken);
        setUser(res.data.user);
        setIsAuthenticated(true);
        setLoading(false);
        return { success: true, user: res.data.user };
      }
      setLoading(false);
      return { success: false, message: "Verification failed." };
    } catch (err) {
      setLoading(false);
      return {
        success: false,
        message: err.response?.data?.message || "Verification code is invalid or expired."
      };
    }
  };

  // Action: Resend registration OTP
  const resendOtp = async (userId) => {
    try {
      const res = await api.post("/auth/resend-otp", { userId });
      if (res.data && res.data.success) {
        return { success: true, message: res.data.message };
      }
      return { success: false, message: "Failed to dispatch code." };
    } catch (err) {
      return {
        success: false,
        message: err.response?.data?.message || "Failed to dispatch code."
      };
    }
  };

  // Action: Update user profile
  const updateProfile = async (updates) => {
    try {
      const res = await api.put("/auth/profile", updates);
      if (res.data && res.data.success) {
        setUser(res.data.user);
        return { success: true, user: res.data.user };
      }
      return { success: false, message: "Profile update failed." };
    } catch (err) {
      return {
        success: false,
        message: err.response?.data?.message || "Profile update failed."
      };
    }
  };

  // Safe direct user updater for components (e.g. Onboarding, Profile)
  const handleSetUser = (userData) => {
    setUser(userData);
    setIsAuthenticated(!!userData);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser: handleSetUser,
        token,
        setToken,
        loading,
        isAuthenticated,
        setIsAuthenticated,
        login,
        register,
        verifyOtp,
        resendOtp,
        logout,
        loadUser,
        fetchCurrentUser: loadUser,
        updateProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export { AuthContext };
export default AuthContext;
