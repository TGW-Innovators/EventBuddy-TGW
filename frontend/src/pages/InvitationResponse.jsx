import React from "react";
import { useSearchParams, Link } from "react-router-dom";
import { Zap, CheckCircle, XCircle, AlertCircle, ArrowRight, Clock } from "lucide-react";

const InvitationResponse = () => {
  const [searchParams] = useSearchParams();
  const status = searchParams.get("status");
  const eventTitle = searchParams.get("eventTitle");
  const message = searchParams.get("message");

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-dashboard px-4 overflow-hidden">
      {/* Ambient background glows */}
      <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-primary/10 rounded-full blur-[100px] pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 translate-x-1/2 translate-y-1/2 w-96 h-96 bg-secondary/5 rounded-full blur-[100px] pointer-events-none" />

      {/* Center card container */}
      <div className="w-full max-w-md glass-card glow-primary p-8 sm:p-10 text-center space-y-6 z-10 animate-in zoom-in-95 duration-200">
        
        {/* Brand header */}
        <div className="flex flex-col items-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-secondary shadow-lg mb-4">
            <Zap className="h-5 w-5 text-white fill-white" />
          </div>
          <span className="font-bold text-lg tracking-tight">EventBuddy<span className="text-primary font-extrabold">OS</span></span>
        </div>

        {/* Status Indicators */}
        {status === "accepted" && (
          <div className="space-y-4">
            <div className="h-16 w-16 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle className="h-8 w-8" />
            </div>
            <h2 className="text-2xl font-extrabold text-white">Invitation Accepted!</h2>
            <p className="text-xs text-slate-400 leading-relaxed px-2">
              You have successfully joined the challenge team for <strong className="text-slate-200">"{eventTitle}"</strong>.
            </p>
            <p className="text-[11px] text-slate-500">
              Once all other invited teammates accept, your registration status will change to Confirmed.
            </p>
          </div>
        )}

        {status === "confirmed" && (
          <div className="space-y-4">
            <div className="h-16 w-16 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle className="h-8 w-8" />
            </div>
            <h2 className="text-2xl font-extrabold text-white">Team Registration Confirmed!</h2>
            <p className="text-xs text-slate-400 leading-relaxed px-2">
              All teammates have accepted and your team is confirmed for <strong className="text-slate-200">"{eventTitle}"</strong>.
            </p>
            <p className="text-[11px] text-slate-500">
              Your team can now access the event workspace. A confirmation email has been sent to the team.
            </p>
          </div>
        )}

        {status === "waitlisted" && (
          <div className="space-y-4">
            <div className="h-16 w-16 bg-violet-500/10 border border-violet-500/20 text-violet-300 rounded-full flex items-center justify-center mx-auto">
              <Clock className="h-8 w-8" />
            </div>
            <h2 className="text-2xl font-extrabold text-white">Team Added to Waitlist</h2>
            <p className="text-xs text-slate-400 leading-relaxed px-2">
              All teammates have accepted. Your team is now waiting for enough participant places to become available for <strong className="text-slate-200">"{eventTitle}"</strong>.
            </p>
            <p className="text-[11px] text-slate-500">
              We will email the team when it is promoted. The full team is promoted together, without exceeding event capacity.
            </p>
          </div>
        )}

        {status === "declined" && (
          <div className="space-y-4">
            <div className="h-16 w-16 bg-red-500/10 border border-red-500/20 text-red-400 rounded-full flex items-center justify-center mx-auto">
              <XCircle className="h-8 w-8" />
            </div>
            <h2 className="text-2xl font-extrabold text-white">Invitation Declined</h2>
            <p className="text-xs text-slate-400 leading-relaxed px-2">
              You have declined the team invitation for <strong className="text-slate-200">"{eventTitle}"</strong>.
            </p>
            <p className="text-[11px] text-slate-500">
              The pending registration has been cancelled, and the team leader has been notified.
            </p>
          </div>
        )}

        {status === "error" && (
          <div className="space-y-4">
            <div className="h-16 w-16 bg-yellow-500/10 border border-yellow-500/20 text-yellow-500 rounded-full flex items-center justify-center mx-auto animate-pulse">
              <AlertCircle className="h-8 w-8" />
            </div>
            <h2 className="text-2xl font-extrabold text-white">Invalid Invitation</h2>
            <p className="text-xs text-slate-400 leading-relaxed px-2">
              {message || "The invitation response is expired, already responded, or invalid."}
            </p>
          </div>
        )}

        <div className="pt-4 border-t border-white/5 flex flex-col gap-3">
          <Link
            to="/login"
            className="w-full btn-primary py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-1.5"
          >
            <span>Go to dashboard</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            to="/"
            className="text-xs text-slate-400 hover:text-white transition-colors"
          >
            Back to homepage
          </Link>
        </div>

      </div>
    </div>
  );
};

export default InvitationResponse;
