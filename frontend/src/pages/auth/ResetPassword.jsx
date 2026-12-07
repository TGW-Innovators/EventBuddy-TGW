import React, { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import api from "../../services/api";
import { toast } from "react-hot-toast";
import { Zap, Eye, EyeOff, ShieldAlert, CheckCircle } from "lucide-react";

const ResetPassword = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token");
  const email = searchParams.get("email");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg("");
    setSuccessMsg("");

    if (!token || !email) {
      setErrorMsg("Missing or invalid password reset link parameters.");
      return;
    }

    if (password.length < 6) {
      setErrorMsg("Password must be at least 6 characters long.");
      return;
    }

    if (password !== confirmPassword) {
      setErrorMsg("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await api.post("/auth/reset-password", {
        token,
        email,
        newPassword: password
      });

      if (res.data && res.data.success) {
        setSuccessMsg(res.data.message || "Password updated successfully!");
        toast.success("Password reset complete!");
        setTimeout(() => {
          navigate("/login");
        }, 2000);
      } else {
        setErrorMsg("Failed to reset password.");
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || "Invalid or expired reset link. Please request a new one.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-dashboard px-4 overflow-hidden">
      {/* Background radial overlays */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-primary/10 rounded-full blur-[100px] pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 translate-x-1/2 translate-y-1/2 w-96 h-96 bg-secondary/5 rounded-full blur-[100px] pointer-events-none" />

      {/* Main glass card */}
      <div className="w-full max-w-md glass-card glow-primary float-slow z-10 p-8 sm:p-10">
        
        {/* Brand header */}
        <div className="flex flex-col items-center mb-8">
          <Link to="/" className="flex flex-col items-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-secondary shadow-lg shadow-primary/20 mb-3 hover:scale-105 transition-transform">
              <Zap className="h-6 w-6 text-white fill-white" />
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight">
              Event<span className="text-primary font-extrabold">Buddy</span>
            </h1>
          </Link>
          <p className="text-sm text-slate-400 mt-2">Enter your new secure password</p>
        </div>

        {/* Error message alert box */}
        {errorMsg && (
          <div
            id="reset-error"
            role="alert"
            aria-live="assertive"
            className="flex items-center gap-2 mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm"
          >
            <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Success message alert box */}
        {successMsg && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 mb-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-sm"
          >
            <CheckCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
        )}

        {!successMsg ? (
          <form onSubmit={handleSubmit} className="space-y-5">
            {/* New Password input field */}
            <div className="space-y-1 relative">
              <label htmlFor="reset-password" className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                New Password
              </label>
              <div className="relative">
                <input
                  id="reset-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  aria-invalid={Boolean(errorMsg)}
                  aria-describedby={errorMsg ? "reset-error" : undefined}
                  className="w-full rounded-xl bg-surface border border-white/10 pl-4 pr-10 py-3 text-text-primary placeholder-text-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                  disabled={isSubmitting}
                  required
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-r-xl"
                  disabled={isSubmitting}
                >
                  {showPassword ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
                </button>
              </div>
            </div>

            {/* Confirm Password input field */}
            <div className="space-y-1">
              <label htmlFor="reset-confirm-password" className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Confirm Password
              </label>
              <input
                id="reset-confirm-password"
                type={showPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                aria-invalid={Boolean(errorMsg)}
                aria-describedby={errorMsg ? "reset-error" : undefined}
                className="w-full rounded-xl bg-surface border border-white/10 px-4 py-3 text-text-primary placeholder-text-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200"
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Submit button */}
            <button
              type="submit"
              className="w-full btn-primary font-bold py-3.5 transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed mt-2"
              disabled={isSubmitting}
            >
              {isSubmitting ? (
                <div className="flex items-center justify-center gap-2">
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  <span>Updating password...</span>
                </div>
              ) : (
                "Update Password"
              )}
            </button>
          </form>
        ) : (
          <div className="text-center mt-6">
            <p className="text-slate-400 mb-4">Redirecting to login screen...</p>
            <Link to="/login" className="btn-primary inline-block w-full py-3.5">
              Go to Login
            </Link>
          </div>
        )}
      </div>
    </div>
  );
};

export default ResetPassword;
