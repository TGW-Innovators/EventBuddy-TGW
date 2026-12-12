import React, { useState, useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../hooks/useAuth";
import { toast } from "react-hot-toast";
import { Zap, Eye, EyeOff, ShieldAlert } from "lucide-react";
import SocialAuthButtons from "../../components/auth/SocialAuthButtons";
import { getDashboardPathForRole, getSafeRedirectPath } from "../../utils/authRedirect";

const Login = () => {
  const { login, loadUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectUrl = searchParams.get("redirect");
  const tokenParam = searchParams.get("token");
  const errorParam = searchParams.get("error");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Handle incoming OAuth callback tokens
  useEffect(() => {
    let cancelled = false;

    const handleOAuthToken = async () => {
      if (!tokenParam) return;

      localStorage.setItem("token", tokenParam);
      const result = await loadUser();
      if (cancelled) return;

      if (result?.success) {
        toast.success("Successfully authenticated with social login!");
        const fallbackTarget = getDashboardPathForRole(result.user?.role);
        const safeTarget = getSafeRedirectPath(redirectUrl, fallbackTarget);
        navigate(safeTarget, { replace: true });
      } else {
        localStorage.removeItem("token");
        setErrorMsg("Social login session could not be verified. Please try again.");
      }
    };

    handleOAuthToken();

    if (errorParam) {
      if (errorParam === "google_not_configured") {
        setErrorMsg("Google OAuth is not configured in backend .env");
      } else if (errorParam === "facebook_not_configured") {
        setErrorMsg("Facebook OAuth is not configured in backend .env");
      } else {
        setErrorMsg(decodeURIComponent(errorParam));
      }
    }

    return () => {
      cancelled = true;
    };
  }, [tokenParam, errorParam, redirectUrl, navigate, loadUser]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg("");

    if (!email || !password) {
      setErrorMsg("Please fill in both email and password fields.");
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await login(email, password);

      if (result.success) {
        toast.custom((t) => (
          <div
            className={`${
              t.visible ? 'animate-in fade-in zoom-in-95' : 'animate-out fade-out zoom-out-95'
            } max-w-md w-full bg-surface border border-primary/30 shadow-xl shadow-primary/10 rounded-2xl p-4 flex items-center gap-3 text-text-primary pointer-events-auto`}
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-secondary">
              <Zap className="h-5 w-5 text-white fill-white" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-bold text-primary uppercase tracking-widest">Login Successful</p>
              <p className="text-sm font-semibold truncate text-white">Welcome back, {result.user.name}!</p>
            </div>
          </div>
        ), { duration: 4000 });
        
        const fallbackTarget = getDashboardPathForRole(result.user?.role);
        navigate(getSafeRedirectPath(redirectUrl, fallbackTarget));
      } else if (result.requiresVerification) {
        toast.error(result.message);
        navigate("/onboarding", { search: `?step=2&userId=${result.userId}&email=${encodeURIComponent(email)}` });
      } else {
        setErrorMsg(result.message || "Invalid credentials. Please try again.");
      }
    } catch (err) {
      setErrorMsg("A connection error occurred. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-dashboard px-4 overflow-hidden py-12">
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
          <p className="text-sm text-slate-400 mt-2">Log in to manage or join premium events</p>
        </div>

        {/* Error message alert box */}
        {errorMsg && (
          <div
            id="login-error"
            role="alert"
            aria-live="assertive"
            className="flex items-center gap-2 mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm"
          >
            <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Email input field */}
          <div className="space-y-1">
            <label htmlFor="login-email" className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Email Address
            </label>
            <input
              id="login-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              aria-invalid={Boolean(errorMsg)}
              aria-describedby={errorMsg ? "login-error" : undefined}
              className="w-full rounded-xl bg-surface border border-white/10 px-4 py-2.5 text-text-primary placeholder-text-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200 text-sm"
              disabled={isSubmitting}
              required
            />
          </div>

          {/* Password input field */}
          <div className="space-y-1 relative">
            <div className="flex items-center justify-between">
              <label htmlFor="login-password" className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Password
              </label>
              <Link
                to="/forgot-password"
                className="text-xs font-semibold text-primary hover:text-primary/80 hover:underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
              >
                Forgot Password?
              </Link>
            </div>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                aria-invalid={Boolean(errorMsg)}
                aria-describedby={errorMsg ? "login-error" : undefined}
                className="w-full rounded-xl bg-surface border border-white/10 pl-4 pr-10 py-2.5 text-text-primary placeholder-text-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:ring-2 focus:ring-primary/50 focus:border-primary transition-all duration-200 text-sm"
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
                {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
          </div>

          {/* Submit button */}
          <button
            type="submit"
            className="w-full btn-primary font-bold py-3 transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed mt-2 text-sm"
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <div className="flex items-center justify-center gap-2">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                <span>Verifying credentials...</span>
              </div>
            ) : (
              "Log In"
            )}
          </button>
        </form>

        {/* Social Authentication */}
        <SocialAuthButtons mode="login" />

        {/* Footer links */}
        <div className="mt-6 text-center text-sm text-slate-400">
          Don't have an account?{" "}
          <Link
            to={`/register${redirectUrl ? `?redirect=${encodeURIComponent(redirectUrl)}` : ""}`}
            className="font-semibold text-primary hover:text-primary/80 hover:underline transition-colors"
          >
            Sign Up
          </Link>
        </div>
      </div>
    </div>
  );
};

export default Login;
