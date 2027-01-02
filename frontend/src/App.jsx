import React, { Suspense, lazy } from "react";
import { BrowserRouter as Router, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "./context/AuthContext";
import RoleGuard from "./components/auth/RoleGuard";
import ErrorBoundary from "./components/ui/ErrorBoundary";

// Lazy-loaded Route Pages
const LandingPage = lazy(() => import("./pages/LandingPage"));
const Login = lazy(() => import("./pages/auth/Login"));
const Register = lazy(() => import("./pages/auth/Register"));
const VerifyOTP = lazy(() => import("./pages/auth/VerifyOTP"));
const ForgotPassword = lazy(() => import("./pages/auth/ForgotPassword"));
const ResetPassword = lazy(() => import("./pages/auth/ResetPassword"));
const OrganizerDashboard = lazy(() => import("./pages/OrganizerDashboard"));
const ParticipantDashboard = lazy(() => import("./pages/ParticipantDashboard"));
const EventCreate = lazy(() => import("./pages/EventCreate"));
const EventEdit = lazy(() => import("./pages/EventEdit"));
const EventDetail = lazy(() => import("./pages/EventDetail"));
const EventSubmit = lazy(() => import("./pages/EventSubmit"));
const InvitationResponse = lazy(() => import("./pages/InvitationResponse"));
const AiOrganizerDashboard = lazy(() => import("./pages/AiOrganizerDashboard"));
const FormGenerator = lazy(() => import("./pages/FormGenerator"));
const EmailScheduler = lazy(() => import("./pages/EmailScheduler"));
const PublicFormView = lazy(() => import("./pages/PublicFormView"));
const TeamMatching = lazy(() => import("./pages/TeamMatching"));
const Profile = lazy(() => import("./pages/Profile"));
const NotFound = lazy(() => import("./pages/NotFound"));
const Unsubscribe = lazy(() => import("./pages/Unsubscribe"));
const EventsDiscovery = lazy(() => import("./pages/EventsDiscovery"));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard"));
const PublicProfile = lazy(() => import("./pages/PublicProfile"));
const Notifications = lazy(() => import("./pages/Notifications"));
const MultiStepOnboarding = lazy(() => import("./pages/auth/MultiStepOnboarding"));

function RouteLoadingFallback() {
  return (
    <div
      className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-200"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
        <span className="text-sm font-medium text-slate-400">Loading page...</span>
      </div>
    </div>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <Router>
        <AuthProvider>
        {/* Global Toast Notifications */}
        <Toaster
          position="top-right"
          toastOptions={{
            duration: 4000,
            style: {
              background: "#1e293b",
              color: "#ffffff",
              border: "1px solid rgba(255, 255, 255, 0.05)",
              borderRadius: "12px",
            },
            success: {
              iconTheme: {
                primary: "#10b981",
                secondary: "#ffffff",
              },
            },
            error: {
              iconTheme: {
                primary: "#f43f5e",
                secondary: "#ffffff",
              },
            },
          }}
        />
        
        <Suspense fallback={<RouteLoadingFallback />}>
        <Routes>
          {/* Public Routing */}
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/onboarding" element={<MultiStepOnboarding />} />
          <Route path="/verify-otp" element={<VerifyOTP />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/events" element={<EventsDiscovery />} />
          <Route path="/events/:id" element={<EventDetail />} />
          <Route
            path="/notifications"
            element={
              <RoleGuard allowedRoles={["organizer", "participant", "judge", "admin"]}>
                <Notifications />
              </RoleGuard>
            }
          />
          <Route path="/invitation-response" element={<InvitationResponse />} />
          <Route path="/unsubscribe" element={<Unsubscribe />} />
          <Route
            path="/profile"
            element={
              <RoleGuard allowedRoles={["organizer", "participant", "judge", "admin"]}>
                <Profile />
              </RoleGuard>
            }
          />
          <Route
            path="/admin"
            element={
              <RoleGuard allowedRoles={["admin"]}>
                <AdminDashboard />
              </RoleGuard>
            }
          />

          {/* Organizer Protected Routing */}
          <Route
            path="/organizer"
            element={
              <RoleGuard allowedRoles={["organizer", "admin"]}>
                <OrganizerDashboard />
              </RoleGuard>
            }
          />
          <Route
            path="/organizer/events/create"
            element={
              <RoleGuard allowedRoles={["organizer", "admin"]}>
                <EventCreate />
              </RoleGuard>
            }
          />
          <Route
            path="/organizer/events/:id/edit"
            element={
              <RoleGuard allowedRoles={["organizer", "admin"]}>
                <EventEdit />
              </RoleGuard>
            }
          />
          <Route
            path="/organizer/events/:id/ai-dashboard"
            element={
              <RoleGuard allowedRoles={["organizer", "admin"]}>
                <AiOrganizerDashboard />
              </RoleGuard>
            }
          />
          <Route
            path="/organizer/events/:id/forms"
            element={
              <RoleGuard allowedRoles={["organizer", "admin"]}>
                <FormGenerator />
              </RoleGuard>
            }
          />
          <Route
            path="/organizer/events/:id/emails"
            element={
              <RoleGuard allowedRoles={["organizer", "admin"]}>
                <EmailScheduler />
              </RoleGuard>
            }
          />

          {/* Participant Protected Routing */}
          <Route
            path="/participant"
            element={
              <RoleGuard allowedRoles={["participant"]}>
                <ParticipantDashboard />
              </RoleGuard>
            }
          />
          <Route
            path="/participant/events/:eventId/submit"
            element={
              <RoleGuard allowedRoles={["participant"]}>
                <EventSubmit />
              </RoleGuard>
            }
          />
          <Route
            path="/participant/events/:eventId/team-matching"
            element={
              <RoleGuard allowedRoles={["participant"]}>
                <TeamMatching />
              </RoleGuard>
            }
          />

          {/* Public Form Route (No Auth Required) */}
          <Route path="/forms/:formId" element={<PublicFormView />} />

          {/* D3: Public User Profile */}
          <Route path="/profile/:userId" element={<PublicProfile />} />

          {/* Global Fallback Route */}
          <Route path="*" element={<NotFound />} />
        </Routes>
        </Suspense>
      </AuthProvider>
    </Router>
    </ErrorBoundary>
  );
}

export default App;
