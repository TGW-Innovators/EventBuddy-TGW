import React, { useState, useEffect, useContext } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AuthContext } from "../../context/AuthContext";
import api from "../../services/api";
import { toast } from "react-hot-toast";
import SocialAuthButtons from "../../components/auth/SocialAuthButtons";
import {
  Zap, CheckCircle2, ShieldCheck, User, Building, BookOpen,
  Briefcase, Camera, ArrowRight, ArrowLeft, Eye, EyeOff,
  RefreshCw, Sparkles, Trophy, Globe, Linkedin, Github, ExternalLink,
  Code2, Users, Check
} from "lucide-react";

const SKILL_OPTIONS = [
  "Frontend", "Backend", "Full Stack", "AI/ML", "Data Science",
  "DevOps", "Mobile (React Native/Flutter)", "iOS (Swift)", "Android (Kotlin)",
  "IoT", "Blockchain / Web3", "Cloud (AWS/GCP/Azure)", "Cybersecurity",
  "UI/UX Design", "Product Management", "Python", "JavaScript/TypeScript",
  "Rust", "Go", "Solidity", "Docker/Kubernetes"
];

const DOMAIN_OPTIONS = [
  "Hackathons", "Case Studies", "Quizzes", "Seminars",
  "Workshops", "Internships", "Open Source", "Design Sprints"
];

const DEGREE_OPTIONS = ["B.Tech / B.E.", "BCA", "MCA", "MBA", "B.Sc", "M.Sc", "M.Tech", "B.Des / M.Des", "Other"];
const BRANCH_OPTIONS = ["Computer Science & Engineering (CSE)", "AI & Machine Learning", "Data Science", "Information Technology (IT)", "Electronics & Communication (ECE)", "Electrical Engineering (EE)", "Mechanical Engineering", "Civil Engineering", "Other"];
const ORG_TYPES = [
  { value: "college", label: "College / University" },
  { value: "company", label: "Enterprise / Company" },
  { value: "startup", label: "Startup" },
  { value: "ngo", label: "NGO / Non-Profit" },
  { value: "government", label: "Government Body" },
  { value: "other", label: "Community / Club" }
];

const POPULAR_COLLEGES = [
  "Indian Institute of Technology (IIT) Delhi",
  "Indian Institute of Technology (IIT) Bombay",
  "Indian Institute of Technology (IIT) Madras",
  "Indian Institute of Technology (IIT) Kanpur",
  "Indian Institute of Technology (IIT) Kharagpur",
  "Birla Institute of Technology and Science (BITS) Pilani",
  "National Institute of Technology (NIT) Trichy",
  "Delhi Technological University (DTU)",
  "Netaji Subhas University of Technology (NSUT)",
  "Vellore Institute of Technology (VIT)",
  "Manipal Institute of Technology",
  "SRM Institute of Science and Technology"
];

const COUNTRY_CODES = [
  { code: "+91", country: "India", flag: "🇮🇳" },
  { code: "+1", country: "USA / Canada", flag: "🇺🇸" },
  { code: "+44", country: "UK", flag: "🇬🇧" },
  { code: "+65", country: "Singapore", flag: "🇸🇬" },
  { code: "+49", country: "Germany", flag: "🇩🇪" },
  { code: "+61", country: "Australia", flag: "🇦🇺" },
  { code: "+971", country: "UAE", flag: "🇦🇪" }
];

const MultiStepOnboarding = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user: authUser, setUser, loadUser } = useContext(AuthContext);

  // Read URL query params
  const initialStep = parseInt(searchParams.get("step"), 10) || 1;
  const tokenParam = searchParams.get("token");
  const roleParam = searchParams.get("role") || "participant";
  const providerParam = searchParams.get("provider");
  const userIdParam = searchParams.get("userId") || "";
  const emailParam = searchParams.get("email") || "";

  const [currentStep, setCurrentStep] = useState(initialStep);
  const [userId, setUserId] = useState(userIdParam);
  const [loading, setLoading] = useState(false);
  const [accessibleError, setAccessibleError] = useState("");
  const reportError = (message) => { setAccessibleError(message); return toast.error(message); };
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showWelcomeModal, setShowWelcomeModal] = useState(false);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [isOAuthUser, setIsOAuthUser] = useState(Boolean(tokenParam || providerParam));

  // Timer state for Step 2
  const [countdown, setCountdown] = useState(120);
  const [canResend, setCanResend] = useState(false);

  // Step 1: Basic Identity
  const [formData, setFormData] = useState({
    name: "",
    email: emailParam,
    countryCode: "+91",
    phone: "",
    password: "",
    confirmPassword: "",
    role: roleParam,
  });

  // Step 2: Verification
  const [emailOtp, setEmailOtp] = useState("");
  const [mobileOtp, setMobileOtp] = useState("");

  // Step 3: Academic / Organization Details
  const [academicData, setAcademicData] = useState({
    degree: "B.Tech / B.E.",
    branch: "Computer Science & Engineering (CSE)",
    college: "",
    yearOfStudy: "3rd Year",
    graduationYear: 2026,
    city: "",
    state: "",
    country: "India",
  });

  const [orgData, setOrgData] = useState({
    organizationName: "",
    organizationType: "college",
    organizationWebsite: "",
    designation: "",
    city: "",
    state: "",
    country: "India",
    gstNumber: "",
  });

  // Step 4: Professional Profile & Skills
  const [profileData, setProfileData] = useState({
    linkedinUrl: "",
    githubUrl: "",
    portfolioUrl: "",
    skills: [],
    domainInterests: [],
    lookingForTeam: true,
    bio: "",
    // Organizer specifics
    organizationDescription: "",
    previousEventsCount: 0,
    expectedMonthlyEvents: "1-2",
  });

  // Step 5: Profile Photo
  const [avatar, setAvatar] = useState("");
  const [avatarPreview, setAvatarPreview] = useState("");

  // College search dropdown filter
  const [collegeSearch, setCollegeSearch] = useState("");
  const [showCollegeDropdown, setShowCollegeDropdown] = useState(false);

  // Handle Token passed from Social OAuth Callback
  useEffect(() => {
    if (tokenParam) {
      localStorage.setItem("token", tokenParam);
      api.defaults.headers.common["Authorization"] = `Bearer ${tokenParam}`;
      if (typeof loadUser === "function") {
        loadUser();
      }
    }
  }, [tokenParam, loadUser]);

  // Hydrate user profile details from AuthContext user object
  useEffect(() => {
    if (authUser) {
      setUserId((prev) => prev || authUser.id || authUser._id || "");

      if (authUser.authProvider && authUser.authProvider !== "local") {
        setIsOAuthUser(true);
      }
      if (authUser.smsEnabled !== undefined) {
        setSmsEnabled(authUser.smsEnabled);
      }

      // If user already fully completed onboarding, redirect immediately
      if (authUser.isOnboardingComplete) {
        toast.success("Welcome back! Redirecting to your dashboard...");
        const target = authUser.role === "admin" ? "/admin" : authUser.role === "organizer" ? "/organizer" : "/participant";
        navigate(target);
        return;
      }

      // Prefill all available user profile fields without wiping user selection
      setFormData((prev) => ({
        ...prev,
        name: prev.name || authUser.name || "",
        email: prev.email || authUser.email || "",
        phone: prev.phone || (authUser.phone ? authUser.phone.replace(/^\+\d{1,3}/, "") : ""),
        role: prev.role || authUser.role || roleParam,
      }));

      if (authUser.avatar) {
        setAvatarPreview((prev) => prev || authUser.avatar);
        setAvatar((prev) => prev || authUser.avatar);
      }

      if (authUser.college || authUser.degree) {
        setAcademicData((prev) => ({
          ...prev,
          degree: authUser.degree || prev.degree,
          branch: authUser.branch || prev.branch,
          college: authUser.college || prev.college,
          yearOfStudy: authUser.yearOfStudy || prev.yearOfStudy,
          graduationYear: authUser.graduationYear || prev.graduationYear,
          city: authUser.city || prev.city,
          state: authUser.state || prev.state,
          country: authUser.country || prev.country,
        }));
      }

      if (authUser.organizationName) {
        setOrgData((prev) => ({
          ...prev,
          organizationName: authUser.organizationName || prev.organizationName,
          organizationType: authUser.organizationType || prev.organizationType,
          organizationWebsite: authUser.organizationWebsite || prev.organizationWebsite,
          designation: authUser.designation || prev.designation,
          city: authUser.city || prev.city,
          state: authUser.state || prev.state,
          country: authUser.country || prev.country,
        }));
      }

      if (authUser.skills?.length || authUser.domainInterests?.length || authUser.bio) {
        setProfileData((prev) => ({
          ...prev,
          skills: authUser.skills || prev.skills,
          domainInterests: authUser.domainInterests || prev.domainInterests,
          linkedinUrl: authUser.linkedinUrl || prev.linkedinUrl,
          githubUrl: authUser.githubUrl || prev.githubUrl,
          portfolioUrl: authUser.portfolioUrl || prev.portfolioUrl,
          bio: authUser.bio || prev.bio,
        }));
      }

      // Start at the requested or computed step
      if (initialStep > 1) {
        setCurrentStep(initialStep);
      } else if (authUser.onboardingStep) {
        setCurrentStep(authUser.onboardingStep);
      }
    }
  }, [authUser, initialStep, roleParam, navigate]);

  // Step 2 Countdown effect
  useEffect(() => {
    let timer;
    if (currentStep === 2 && countdown > 0) {
      timer = setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) {
            setCanResend(true);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => clearInterval(timer);
  }, [currentStep, countdown]);

  // Password strength calculation
  const calculatePasswordStrength = (pwd) => {
    if (!pwd) return { score: 0, label: "Empty", color: "bg-slate-700" };
    let score = 0;
    if (pwd.length >= 8) score += 1;
    if (/[A-Z]/.test(pwd)) score += 1;
    if (/[0-9]/.test(pwd)) score += 1;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 1;

    if (score === 1) return { score: 25, label: "Weak", color: "bg-red-500" };
    if (score === 2) return { score: 50, label: "Fair", color: "bg-amber-500" };
    if (score === 3) return { score: 75, label: "Good", color: "bg-blue-500" };
    return { score: 100, label: "Strong", color: "bg-emerald-500" };
  };

  const passwordStrength = calculatePasswordStrength(formData.password);

  // Profile completion score
  const calculateCompletion = () => {
    let score = 20;
    if (currentStep >= 2) score += 20;
    if (currentStep >= 3) score += 20;
    if (currentStep >= 4) score += 20;
    if (currentStep >= 5) score += 20;
    return score;
  };

  // STEP 1 SUBMIT
  const handleStep1Submit = async (e) => {
    setAccessibleError("");
    e.preventDefault();
    if (!formData.name.trim()) return reportError("Full name is required.");
    if (!formData.email.trim() || !/\S+@\S+\.\S+/.test(formData.email)) return reportError("Valid email address is required.");

    const fullPhone = formData.phone.trim() ? `${formData.countryCode}${formData.phone.replace(/^0+/, "")}` : "";

    if (!isOAuthUser) {
      if (!formData.phone.trim() || formData.phone.length < 7) return reportError("Valid mobile number is required.");
      if (passwordStrength.score < 75) return reportError("Password must be at least 8 chars with uppercase, number & symbol.");
      if (formData.password !== formData.confirmPassword) return reportError("Passwords do not match.");
    }

    setLoading(true);
    try {
      if (isOAuthUser) {
        // Authenticated OAuth continuation
        const res = await api.post("/auth/onboarding/step1", {
          name: formData.name.trim(),
          role: formData.role,
          phone: fullPhone,
        });

        if (res.data?.success) {
          if (typeof setUser === "function" && res.data.user) setUser(res.data.user);
          if (res.data.smsEnabled !== undefined) setSmsEnabled(res.data.smsEnabled);

          if (res.data.step === 2) {
            setCurrentStep(2);
            setCountdown(120);
            setCanResend(false);
            toast.success("Verification code sent to your mobile.");
          } else {
            toast.success("Role & details confirmed!");
            setCurrentStep(3);
          }
        }
      } else {
        // Local Registration
        const res = await api.post("/auth/register", {
          name: formData.name.trim(),
          email: formData.email.trim().toLowerCase(),
          phone: fullPhone,
          password: formData.password,
          role: formData.role,
        });

        if (res.data?.success) {
          setUserId(res.data.userId);
          if (res.data.smsEnabled !== undefined) setSmsEnabled(res.data.smsEnabled);
          setCurrentStep(2);
          setCountdown(120);
          setCanResend(false);
          toast.success(res.data.message || "Verification code sent to your email!");
        }
      }
    } catch (err) {
      reportError(err.response?.data?.message || "Registration failed. Try again.");
    } finally {
      setLoading(false);
    }
  };

  // STEP 2 SUBMIT (Dual OTP Verification)
  const handleStep2Submit = async (e) => {
    setAccessibleError("");
    e.preventDefault();
    if (emailOtp.length !== 6) return reportError("Please enter the complete 6-digit Email OTP.");

    setLoading(true);
    try {
      const res = await api.post("/auth/verify-dual-otp", {
        userId,
        emailOtp,
        mobileOtp: mobileOtp || undefined,
      });

      if (res.data?.success) {
        localStorage.setItem("token", res.data.token);
        api.defaults.headers.common["Authorization"] = `Bearer ${res.data.token}`;
        if (typeof setUser === "function" && res.data.user) setUser(res.data.user);
        toast.success("Identity verified successfully!");
        setCurrentStep(3);
      }
    } catch (err) {
      reportError(err.response?.data?.message || "Invalid or expired OTP.");
    } finally {
      setLoading(false);
    }
  };

  // Resend OTP handler
  const handleResendOtp = async () => {
    if (!canResend) return;
    setLoading(true);
    try {
      const res = await api.post("/auth/resend-dual-otp", { userId });
      if (res.data?.success) {
        toast.success("New verification codes dispatched!");
        setCountdown(120);
        setCanResend(false);
      }
    } catch (err) {
      reportError(err.response?.data?.message || "Failed to resend verification codes.");
    } finally {
      setLoading(false);
    }
  };

  // STEP 3 SUBMIT (Academic / Organization Details)
  const handleStep3Submit = async (e) => {
    setAccessibleError("");
    e.preventDefault();
    if (formData.role === "organizer") {
      if (!orgData.organizationName.trim()) return reportError("Organization name is required.");
    } else {
      if (!academicData.college.trim()) return reportError("College / University name is required.");
    }

    setLoading(true);
    try {
      const payload = {
        ...(formData.role === "organizer" ? orgData : academicData),
        role: formData.role,
      };
      const res = await api.post("/auth/onboarding/step3", payload);
      if (res.data?.success) {
        if (typeof setUser === "function" && res.data.user) {
          setUser(res.data.user);
        }
        toast.success("Details saved! Proceeding to skills & interests.");
        setCurrentStep(4);
      }
    } catch (err) {
      reportError(err.response?.data?.message || "Failed to save details.");
    } finally {
      setLoading(false);
    }
  };

  // STEP 4 SUBMIT (Professional Skills & Domains)
  const handleStep4Submit = async (e) => {
    setAccessibleError("");
    e.preventDefault();
    setLoading(true);
    try {
      const payload = {
        ...profileData,
      };
      const res = await api.post("/auth/onboarding/step4", payload);
      if (res.data?.success) {
        if (typeof setUser === "function" && res.data.user) {
          setUser(res.data.user);
        }
        toast.success("Profile skills and domains updated!");
        setCurrentStep(5);
      }
    } catch (err) {
      reportError(err.response?.data?.message || "Failed to save skills.");
    } finally {
      setLoading(false);
    }
  };

  // Handle Photo Upload with Cropping / Preview Simulation
  const handleAvatarChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      return reportError("Profile photo size must be under 5MB.");
    }

    const reader = new FileReader();
    reader.onload = () => {
      setAvatarPreview(reader.result);
      setAvatar(reader.result); // Base64 data URI
    };
    reader.readAsDataURL(file);
  };

  // STEP 5 SUBMIT (Finalize Account)
  const handleStep5Submit = async () => {
    setLoading(true);
    try {
      const res = await api.post("/auth/onboarding/step5", {
        avatar: avatar || avatarPreview,
      });

      if (res.data?.success) {
        if (typeof setUser === "function" && res.data.user) {
          setUser(res.data.user);
        }
        if (typeof loadUser === "function") {
          await loadUser();
        }
        toast.success("🎉 Account setup completed successfully!");
        setShowWelcomeModal(true);
      }
    } catch (err) {
      reportError(err.response?.data?.message || "Failed to complete account registration.");
    } finally {
      setLoading(false);
    }
  };

  const handleFinishAndRedirect = () => {
    const userRole = authUser?.role || formData.role;
    const target = userRole === "admin" ? "/admin" : userRole === "organizer" ? "/organizer" : "/participant";
    navigate(target);
  };

  const toggleSkill = (skill) => {
    setProfileData((prev) => {
      const exists = prev.skills.includes(skill);
      return {
        ...prev,
        skills: exists ? prev.skills.filter((s) => s !== skill) : [...prev.skills, skill],
      };
    });
  };

  const toggleDomain = (domain) => {
    setProfileData((prev) => {
      const exists = prev.domainInterests.includes(domain);
      return {
        ...prev,
        domainInterests: exists ? prev.domainInterests.filter((d) => d !== domain) : [...prev.domainInterests, domain],
      };
    });
  };

  return (
    <div className="relative min-h-screen bg-dashboard text-slate-100 flex flex-col justify-between px-4 py-8 sm:py-12 overflow-x-hidden">
      {/* Background Gradient Orbs */}
      <div className="absolute top-0 left-1/4 -translate-x-1/2 w-[500px] h-[500px] bg-primary/15 rounded-full blur-[140px] pointer-events-none" />
      <div className="absolute bottom-0 right-1/4 translate-x-1/2 w-[500px] h-[500px] bg-secondary/15 rounded-full blur-[140px] pointer-events-none" />

      {/* Brand Header */}
      <div className="max-w-4xl mx-auto w-full flex items-center justify-between z-10 mb-8">
        <Link to="/" className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-secondary shadow-lg shadow-primary/25">
            <Zap className="h-5 w-5 text-white fill-white" />
          </div>
          <span className="text-xl font-extrabold tracking-tight">
            Event<span className="text-primary">Buddy</span>
          </span>
        </Link>
        <div className="flex items-center gap-2 text-xs text-slate-400 font-mono">
          <span>STEP {currentStep} OF 5</span>
          <div className="w-16 h-1.5 bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-primary to-secondary transition-all duration-300"
              style={{ width: `${(currentStep / 5) * 100}%` }}
            />
          </div>
        </div>
      </div>

      {/* Main Wizard Card */}
      <div className="max-w-2xl mx-auto w-full glass-card border border-white/10 glow-primary rounded-2xl p-6 sm:p-10 z-10">
        
        {/* Step Indicator Breadcrumb */}
        <div className="flex items-center justify-between border-b border-white/5 pb-6 mb-8">
          {[
            { step: 1, label: "Identity", icon: User },
            { step: 2, label: "Verify", icon: ShieldCheck },
            { step: 3, label: formData.role === "organizer" ? "Organization" : "Academic", icon: formData.role === "organizer" ? Building : BookOpen },
            { step: 4, label: "Skills", icon: Briefcase },
            { step: 5, label: "Complete", icon: Camera },
          ].map((item) => {
            const Icon = item.icon;
            const isDone = currentStep > item.step;
            const isCurrent = currentStep === item.step;

            return (
              <div key={item.step} className="flex flex-col items-center gap-1.5 flex-1">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold transition-all duration-200 ${
                    isDone
                      ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                      : isCurrent
                      ? "bg-primary text-white shadow-lg shadow-primary/30 ring-2 ring-primary/40"
                      : "bg-slate-800/80 text-slate-500 border border-white/5"
                  }`}
                >
                  {isDone ? <Check className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                </div>
                <span className={`text-[10px] uppercase font-bold tracking-wider hidden sm:block ${isCurrent ? "text-primary" : isDone ? "text-slate-300" : "text-slate-500"}`}>
                  {item.label}
                </span>
              </div>
            );
          })}
        </div>

        {/* ---------------------------------------------------- */}
        {/* STEP 1: BASIC IDENTITY */}
        {/* ---------------------------------------------------- */}
        {currentStep === 1 && (
          <form onSubmit={handleStep1Submit} className="space-y-5">
            <div role="alert" className="text-sm text-red-400">{accessibleError}</div>
            <div>
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <span>Create Your Account</span>
                <Sparkles className="h-4 w-4 text-primary" />
              </h2>
              <p className="text-xs text-slate-400 mt-1">Join the industry-grade hackathon operating system.</p>
            </div>

            {/* Role Switcher */}
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => setFormData((prev) => ({ ...prev, role: "participant" }))}
                className={`p-3.5 rounded-xl border flex flex-col items-center gap-2 transition-all cursor-pointer ${
                  formData.role === "participant"
                    ? "border-primary bg-primary/10 text-white ring-1 ring-primary/40 shadow-lg shadow-primary/10"
                    : "border-white/5 bg-slate-900/50 text-slate-400 hover:border-white/15 hover:text-slate-200"
                }`}
              >
                <Code2 className="h-5 w-5 text-primary" />
                <div className="text-xs font-bold">Participant / Hacker</div>
                <span className="text-[10px] text-slate-500 text-center">Compete, team up & submit projects</span>
              </button>

              <button
                type="button"
                onClick={() => setFormData((prev) => ({ ...prev, role: "organizer" }))}
                className={`p-3.5 rounded-xl border flex flex-col items-center gap-2 transition-all cursor-pointer ${
                  formData.role === "organizer"
                    ? "border-secondary bg-secondary/10 text-white ring-1 ring-secondary/40 shadow-lg shadow-secondary/10"
                    : "border-white/5 bg-slate-900/50 text-slate-400 hover:border-white/15 hover:text-slate-200"
                }`}
              >
                <Building className="h-5 w-5 text-secondary" />
                <div className="text-xs font-bold">Event Organizer</div>
                <span className="text-[10px] text-slate-500 text-center">Host events, AI screening & awards</span>
              </button>
            </div>

            {/* Full Name */}
            <div className="space-y-1">
              <label htmlFor="onboard-field-1" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Full Name *</label>
              <input id="onboard-field-1"
                type="text"
                required
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="e.g. Alex Morgan"
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
              />
            </div>

            {/* Email Address */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor="onboard-field-2" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Email Address *</label>
                {isOAuthUser && (
                  <span className="text-[10px] text-emerald-400 font-bold bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                    ✓ Verified via Google
                  </span>
                )}
              </div>
              <input id="onboard-field-2"
                type="email"
                required
                disabled={isOAuthUser}
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                placeholder="alex@university.edu"
                className={`w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50 ${
                  isOAuthUser ? "opacity-70 cursor-not-allowed" : ""
                }`}
              />
            </div>

            {/* Mobile Number with Country Code */}
            <div className="space-y-1">
              <label htmlFor="onboard-phone" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Mobile Number *</label>
              <div className="flex gap-2">
                <select aria-label="Country calling code"
                  value={formData.countryCode}
                  onChange={(e) => setFormData({ ...formData, countryCode: e.target.value })}
                  className="bg-slate-900 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.flag} {c.code}
                    </option>
                  ))}
                </select>
                <input id="onboard-phone"
                  type="tel"
                  required
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value.replace(/\D/g, "") })}
                  placeholder="9876543210"
                  className="flex-1 bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
              </div>
            </div>

            {/* Password & Confirm Password (Local Signup Only) */}
            {!isOAuthUser && (
              <>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label htmlFor="onboard-field-3" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Password *</label>
                    {formData.password && (
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Strength: <strong className="text-white">{passwordStrength.label}</strong>
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <input id="onboard-field-3"
                      type={showPassword ? "text" : "password"}
                      required
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      placeholder="Min 8 chars, 1 uppercase, 1 number, 1 symbol"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white pr-10 focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {formData.password && (
                    <div className="w-full bg-slate-800 h-1 rounded-full mt-1.5 overflow-hidden">
                      <div
                        className={`h-full ${passwordStrength.color} transition-all duration-300`}
                        style={{ width: `${passwordStrength.score}%` }}
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label htmlFor="onboard-field-4" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Confirm Password *</label>
                  <div className="relative">
                    <input id="onboard-field-4"
                      type={showConfirmPassword ? "text" : "password"}
                      required
                      value={formData.confirmPassword}
                      onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                      placeholder="Re-type your password"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white pr-10 focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full btn-primary py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 mt-4"
            >
              <span>
                {loading
                  ? "Processing..."
                  : isOAuthUser
                  ? "Continue to Academic / Org Details"
                  : "Continue to Verification"}
              </span>
              <ArrowRight className="h-4 w-4" />
            </button>

            {!isOAuthUser && (
              <>
                <SocialAuthButtons mode="signup" />

                <div className="text-center text-xs text-slate-400 pt-2">
                  Already have an account?{" "}
                  <Link to="/login" className="text-primary font-bold hover:underline">
                    Sign In
                  </Link>
                </div>
              </>
            )}
          </form>
        )}

        {/* ---------------------------------------------------- */}
        {/* STEP 2: DUAL OTP VERIFICATION */}
        {/* ---------------------------------------------------- */}
        {currentStep === 2 && (
          <form onSubmit={handleStep2Submit} className="space-y-6">
            <div role="alert" className="text-sm text-red-400">{accessibleError}</div>
            <div className="text-center">
              <div className="w-12 h-12 rounded-2xl bg-primary/10 border border-primary/20 text-primary flex items-center justify-center mx-auto mb-3">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <h2 className="text-xl font-bold text-white">Verify Your Identity</h2>
              <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                We sent a 6-digit verification code to <strong className="text-white">{formData.email}</strong>.
              </p>
            </div>

            <div className="space-y-4 max-w-md mx-auto">
              {/* Email OTP Field */}
              <div className="space-y-1.5">
                <label htmlFor="onboard-field-5" className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                  <span>Email Verification Code *</span>
                  <span className="text-primary text-[10px]">Check Inbox / Spam</span>
                </label>
                <input id="onboard-field-5"
                  type="text"
                  maxLength={6}
                  required
                  value={emailOtp}
                  onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, ""))}
                  placeholder="• • • • • •"
                  className="w-full tracking-[8px] text-center font-mono text-xl bg-slate-900 border border-primary/30 rounded-xl py-3 text-white focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>

              {/* Mobile OTP Field */}
              <div className="space-y-1.5">
                <label htmlFor="onboard-field-6" className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                  <span>Mobile SMS Code</span>
                  <span className={`${smsEnabled ? "text-emerald-400" : "text-amber-400"} text-[10px]`}>
                    {smsEnabled ? "SMS Sent" : "Optional (SMS Service Disabled)"}
                  </span>
                </label>
                <input id="onboard-field-6"
                  type="text"
                  maxLength={6}
                  value={mobileOtp}
                  onChange={(e) => setMobileOtp(e.target.value.replace(/\D/g, ""))}
                  placeholder="• • • • • •"
                  className="w-full tracking-[8px] text-center font-mono text-xl bg-slate-900 border border-white/10 rounded-xl py-3 text-white focus:outline-none focus:ring-2 focus:ring-primary"
                />
                {!smsEnabled && (
                  <p className="text-[10px] text-slate-500">
                    * SMS service is not active in this environment. You only need to enter the Email OTP to proceed.
                  </p>
                )}
              </div>

              {/* Countdown Timer & Resend */}
              <div className="flex items-center justify-between text-xs text-slate-400 pt-2">
                <div>
                  {countdown > 0 ? (
                    <span>Code expires in <strong className="text-primary font-mono">{Math.floor(countdown / 60)}:{(countdown % 60).toString().padStart(2, "0")}</strong></span>
                  ) : (
                    <span className="text-red-400">Codes expired</span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={!canResend || loading}
                  className={`flex items-center gap-1.5 font-bold ${
                    canResend ? "text-primary hover:underline cursor-pointer" : "text-slate-600 cursor-not-allowed"
                  }`}
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Resend OTP</span>
                </button>
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setCurrentStep(1)}
                className="px-5 py-3 rounded-xl border border-white/10 bg-slate-900/50 hover:bg-slate-800 text-slate-300 text-sm font-semibold flex items-center gap-1.5"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Back</span>
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 btn-primary py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2"
              >
                <span>{loading ? "Verifying..." : "Verify & Continue"}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </form>
        )}

        {/* ---------------------------------------------------- */}
        {/* STEP 3: ACADEMIC DETAILS / ORG DETAILS */}
        {/* ---------------------------------------------------- */}
        {currentStep === 3 && (
          <form onSubmit={handleStep3Submit} className="space-y-4">
            <div role="alert" className="text-sm text-red-400">{accessibleError}</div>
            <div>
              <h2 className="text-xl font-bold text-white">
                {formData.role === "organizer" ? "Organization Profile" : "Academic Background"}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {formData.role === "organizer"
                  ? "Help participants learn about your host organization."
                  : "Match with student competitions and college-level hackathons."}
              </p>
            </div>

            {formData.role === "organizer" ? (
              // ORGANIZER FORM
              <div className="space-y-4 pt-2">
                <div className="space-y-1">
                  <label htmlFor="onboard-field-7" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Organization Name *</label>
                  <input id="onboard-field-7"
                    type="text"
                    required
                    value={orgData.organizationName}
                    onChange={(e) => setOrgData({ ...orgData, organizationName: e.target.value })}
                    placeholder="e.g. Google Developer Student Clubs / TechCorp"
                    className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-8" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Organization Type</label>
                    <select id="onboard-field-8"
                      value={orgData.organizationType}
                      onChange={(e) => setOrgData({ ...orgData, organizationType: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/50"
                    >
                      {ORG_TYPES.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="onboard-field-9" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Your Designation / Role</label>
                    <input id="onboard-field-9"
                      type="text"
                      value={orgData.designation}
                      onChange={(e) => setOrgData({ ...orgData, designation: e.target.value })}
                      placeholder="e.g. Lead Organizer / Community Manager"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="onboard-field-10" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Website URL (Optional)</label>
                  <input id="onboard-field-10"
                    type="url"
                    value={orgData.organizationWebsite}
                    onChange={(e) => setOrgData({ ...orgData, organizationWebsite: e.target.value })}
                    placeholder="https://yourorganization.com"
                    className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-11" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">City</label>
                    <input id="onboard-field-11"
                      type="text"
                      value={orgData.city}
                      onChange={(e) => setOrgData({ ...orgData, city: e.target.value })}
                      placeholder="e.g. Bangalore"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-12" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">State</label>
                    <input id="onboard-field-12"
                      type="text"
                      value={orgData.state}
                      onChange={(e) => setOrgData({ ...orgData, state: e.target.value })}
                      placeholder="e.g. Karnataka"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-13" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">GST / Tax ID (Optional)</label>
                    <input id="onboard-field-13"
                      type="text"
                      value={orgData.gstNumber}
                      onChange={(e) => setOrgData({ ...orgData, gstNumber: e.target.value })}
                      placeholder="For invoices"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                </div>
              </div>
            ) : (
              // PARTICIPANT FORM
              <div className="space-y-4 pt-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-14" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Degree / Course *</label>
                    <select id="onboard-field-14"
                      value={academicData.degree}
                      onChange={(e) => setAcademicData({ ...academicData, degree: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/50"
                    >
                      {DEGREE_OPTIONS.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="onboard-field-15" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Specialization / Branch *</label>
                    <select id="onboard-field-15"
                      value={academicData.branch}
                      onChange={(e) => setAcademicData({ ...academicData, branch: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/50"
                    >
                      {BRANCH_OPTIONS.map((b) => <option key={b} value={b}>{b}</option>)}
                    </select>
                  </div>
                </div>

                {/* College Searchable Dropdown + Manual Entry */}
                <div className="space-y-1 relative">
                  <label htmlFor="onboard-field-16" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">College / University Name *</label>
                  <input id="onboard-field-16"
                    type="text"
                    required
                    value={academicData.college}
                    onFocus={() => setShowCollegeDropdown(true)}
                    onChange={(e) => {
                      setAcademicData({ ...academicData, college: e.target.value });
                      setCollegeSearch(e.target.value);
                      setShowCollegeDropdown(true);
                    }}
                    placeholder="Search or enter your institution name..."
                    className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                  {showCollegeDropdown && (
                    <div className="absolute left-0 right-0 top-full mt-1 bg-slate-900 border border-white/15 rounded-xl shadow-2xl max-h-48 overflow-y-auto z-50 divide-y divide-white/5">
                      {POPULAR_COLLEGES.filter((c) =>
                        c.toLowerCase().includes((collegeSearch || "").toLowerCase())
                      ).map((col) => (
                        <div
                          key={col}
                          onClick={() => {
                            setAcademicData({ ...academicData, college: col });
                            setShowCollegeDropdown(false);
                          }}
                          className="px-4 py-2.5 text-xs text-slate-300 hover:bg-primary/20 hover:text-white cursor-pointer transition-colors"
                        >
                          {col}
                        </div>
                      ))}
                      <div
                        onClick={() => setShowCollegeDropdown(false)}
                        className="px-4 py-2 text-[10px] text-slate-500 uppercase font-bold text-center bg-slate-950 cursor-pointer"
                      >
                        ✓ Use custom institution name
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-17" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Year of Study</label>
                    <select id="onboard-field-17"
                      value={academicData.yearOfStudy}
                      onChange={(e) => setAcademicData({ ...academicData, yearOfStudy: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/50"
                    >
                      {["1st Year", "2nd Year", "3rd Year", "4th Year", "Postgraduate", "Alumni / Professional"].map((y) => (
                        <option key={y} value={y}>{y}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="onboard-field-18" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Graduation Year</label>
                    <input id="onboard-field-18"
                      type="number"
                      min={2020}
                      max={2032}
                      value={academicData.graduationYear}
                      onChange={(e) => setAcademicData({ ...academicData, graduationYear: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-19" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">City</label>
                    <input id="onboard-field-19"
                      type="text"
                      value={academicData.city}
                      onChange={(e) => setAcademicData({ ...academicData, city: e.target.value })}
                      placeholder="e.g. New Delhi"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-20" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">State</label>
                    <input id="onboard-field-20"
                      type="text"
                      value={academicData.state}
                      onChange={(e) => setAcademicData({ ...academicData, state: e.target.value })}
                      placeholder="e.g. Delhi"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-21" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Country</label>
                    <input id="onboard-field-21"
                      type="text"
                      value={academicData.country}
                      onChange={(e) => setAcademicData({ ...academicData, country: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex gap-3 pt-4">
              <button
                type="button"
                onClick={() => setCurrentStep(2)}
                className="px-5 py-3 rounded-xl border border-white/10 bg-slate-900/50 hover:bg-slate-800 text-slate-300 text-sm font-semibold flex items-center gap-1.5"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Back</span>
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 btn-primary py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2"
              >
                <span>{loading ? "Saving Details..." : "Save & Proceed to Skills"}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </form>
        )}

        {/* ---------------------------------------------------- */}
        {/* STEP 4: PROFESSIONAL SKILLS & DOMAIN INTERESTS */}
        {/* ---------------------------------------------------- */}
        {currentStep === 4 && (
          <form onSubmit={handleStep4Submit} className="space-y-5">
            <div role="alert" className="text-sm text-red-400">{accessibleError}</div>
            <div>
              <h2 className="text-xl font-bold text-white">
                {formData.role === "organizer" ? "Host Description & Expectations" : "Skills & Professional Footprint"}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {formData.role === "organizer"
                  ? "Describe your team's background and event scale."
                  : "Select tags to receive tailored event recommendations and team invites."}
              </p>
            </div>

            {formData.role === "organizer" ? (
              // ORGANIZER STEP 4
              <div className="space-y-4 pt-2">
                <div className="space-y-1">
                  <label htmlFor="onboard-field-22" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Organization Bio / Description</label>
                  <textarea id="onboard-field-22"
                    rows={3}
                    value={profileData.organizationDescription}
                    onChange={(e) => setProfileData({ ...profileData, organizationDescription: e.target.value })}
                    placeholder="Tell hackathon participants about your community goals and sponsors..."
                    className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50 resize-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-23" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Previous Events Hosted</label>
                    <input id="onboard-field-23"
                      type="number"
                      min={0}
                      value={profileData.previousEventsCount}
                      onChange={(e) => setProfileData({ ...profileData, previousEventsCount: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-24" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Expected Monthly Events</label>
                    <select id="onboard-field-24"
                      value={profileData.expectedMonthlyEvents}
                      onChange={(e) => setProfileData({ ...profileData, expectedMonthlyEvents: e.target.value })}
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/50"
                    >
                      {["1-2", "3-5", "5-10", "10+"].map((cnt) => (
                        <option key={cnt} value={cnt}>{cnt} events / month</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            ) : (
              // PARTICIPANT STEP 4
              <div className="space-y-4 pt-2">
                {/* Social Profiles */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="onboard-field-25" className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                      <Linkedin className="h-3.5 w-3.5 text-blue-400" />
                      <span>LinkedIn URL</span>
                    </label>
                    <input id="onboard-field-25"
                      type="url"
                      value={profileData.linkedinUrl}
                      onChange={(e) => setProfileData({ ...profileData, linkedinUrl: e.target.value })}
                      placeholder="linkedin.com/in/..."
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="onboard-field-26" className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                      <Github className="h-3.5 w-3.5 text-purple-400" />
                      <span>GitHub URL</span>
                    </label>
                    <input id="onboard-field-26"
                      type="url"
                      value={profileData.githubUrl}
                      onChange={(e) => setProfileData({ ...profileData, githubUrl: e.target.value })}
                      placeholder="github.com/..."
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="onboard-field-27" className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                      <Globe className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Portfolio / Website</span>
                    </label>
                    <input id="onboard-field-27"
                      type="url"
                      value={profileData.portfolioUrl}
                      onChange={(e) => setProfileData({ ...profileData, portfolioUrl: e.target.value })}
                      placeholder="https://myportfolio.dev"
                      className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                </div>

                {/* Technical Skills Tags Multi-Select */}
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                    <span id="onboard-skills">Technical Skills (Select all that apply)</span>
                    <span className="text-primary text-[10px]">{profileData.skills.length} selected</span>
                  </div>
                  <div role="group" aria-labelledby="onboard-skills" className="flex flex-wrap gap-2 max-h-36 overflow-y-auto p-1 bg-slate-900/40 rounded-xl border border-white/5">
                    {SKILL_OPTIONS.map((skill) => {
                      const isSelected = profileData.skills.includes(skill);
                      return (
                        <button
                          key={skill} aria-pressed={isSelected}
                          type="button"
                          onClick={() => toggleSkill(skill)}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                            isSelected
                              ? "bg-primary text-white shadow-md shadow-primary/30 border border-primary"
                              : "bg-slate-800 text-slate-400 border border-white/5 hover:border-white/20 hover:text-white"
                          }`}
                        >
                          {isSelected ? `✓ ${skill}` : `+ ${skill}`}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Domain Interests */}
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                    <span id="onboard-domains">Domain Interests</span>
                    <span className="text-secondary text-[10px]">{profileData.domainInterests.length} selected</span>
                  </div>
                  <div role="group" aria-labelledby="onboard-domains" className="flex flex-wrap gap-2">
                    {DOMAIN_OPTIONS.map((domain) => {
                      const isSelected = profileData.domainInterests.includes(domain);
                      return (
                        <button
                          key={domain} aria-pressed={isSelected}
                          type="button"
                          onClick={() => toggleDomain(domain)}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                            isSelected
                              ? "bg-secondary text-white shadow-md shadow-secondary/30 border border-secondary"
                              : "bg-slate-800 text-slate-400 border border-white/5 hover:border-white/20 hover:text-white"
                          }`}
                        >
                          {isSelected ? `✓ ${domain}` : domain}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Team Formation & Bio */}
                <div className="flex items-center justify-between p-3 rounded-xl border border-white/5 bg-slate-900/50">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-primary" />
                    <div>
                      <div className="text-xs font-bold text-white">Open to Team Formation</div>
                      <div className="text-[10px] text-slate-400">Allow other hackers to discover you for team invites</div>
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label="Looking for a team" checked={profileData.lookingForTeam}
                      onChange={(e) => setProfileData({ ...profileData, lookingForTeam: e.target.checked })}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-primary" />
                  </label>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label htmlFor="onboard-bio" className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Short Bio (160 max)</label>
                    <span className="text-[10px] text-slate-500">{profileData.bio.length} / 160</span>
                  </div>
                  <input id="onboard-bio"
                    type="text"
                    maxLength={160}
                    value={profileData.bio}
                    onChange={(e) => setProfileData({ ...profileData, bio: e.target.value })}
                    placeholder="e.g. Full-stack builder passionate about generative AI and Web3..."
                    className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>
              </div>
            )}

            <div className="flex gap-3 pt-4">
              <button
                type="button"
                onClick={() => setCurrentStep(3)}
                className="px-5 py-3 rounded-xl border border-white/10 bg-slate-900/50 hover:bg-slate-800 text-slate-300 text-sm font-semibold flex items-center gap-1.5"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Back</span>
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 btn-primary py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2"
              >
                <span>{loading ? "Saving..." : "Continue to Photo & Complete"}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </form>
        )}

        {/* ---------------------------------------------------- */}
        {/* STEP 5: PHOTO UPLOAD & FINAL COMPLETION CARD */}
        {/* ---------------------------------------------------- */}
        {currentStep === 5 && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <span>Profile Photo & Review</span>
                <Sparkles className="h-5 w-5 text-primary" />
              </h2>
              <p className="text-xs text-slate-400 mt-1">Preview your live EventBuddy OS profile card before launching.</p>
            </div>

            {/* Photo Upload & Preview */}
            <div className="flex flex-col sm:flex-row items-center gap-6 p-4 rounded-2xl bg-slate-900/60 border border-white/5">
              <div className="relative group">
                <div className="w-24 h-24 rounded-2xl overflow-hidden bg-slate-800 border-2 border-primary flex items-center justify-center shadow-xl shadow-primary/20">
                  {avatarPreview ? (
                    <img src={avatarPreview} alt="Avatar" className="w-full h-full object-cover" />
                  ) : (
                    <User className="h-10 w-10 text-slate-500" />
                  )}
                </div>
                <label className="absolute inset-0 bg-black/60 rounded-2xl opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center cursor-pointer transition-opacity text-white text-[10px] font-bold gap-1">
                  <Camera className="h-4 w-4" />
                  <span>Upload</span>
                  <input type="file" accept="image/*" onChange={handleAvatarChange} className="sr-only" />
                </label>
              </div>

              <div className="space-y-1.5 text-center sm:text-left">
                <div className="text-sm font-bold text-white">Upload Your Profile Picture</div>
                <div className="text-xs text-slate-400">PNG, JPG or WebP up to 5MB. Circular cropping automatically applied.</div>
                <label className="inline-block px-4 py-1.5 rounded-lg border border-primary/40 bg-primary/10 text-primary font-bold text-xs cursor-pointer hover:bg-primary/20 transition-colors mt-1">
                  Choose Photo
                  <input type="file" accept="image/*" onChange={handleAvatarChange} className="sr-only" />
                </label>
              </div>
            </div>

            {/* LIVE PROFILE CARD PREVIEW */}
            <div className="glass-card border border-primary/30 rounded-2xl p-6 relative overflow-hidden bg-gradient-to-br from-slate-900 via-slate-900/90 to-primary/10">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-16 h-16 rounded-xl overflow-hidden bg-slate-800 border border-white/10 shrink-0">
                    {avatarPreview ? (
                      <img src={avatarPreview} alt="Preview" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-primary font-black text-xl">
                        {formData.name.charAt(0) || "U"}
                      </div>
                    )}
                  </div>
                  <div>
                    <h3 className="text-base font-extrabold text-white">{formData.name || "Alex Morgan"}</h3>
                    <p className="text-xs text-slate-400 font-mono">{formData.email}</p>
                    <div className="flex items-center gap-2 mt-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/20 text-primary border border-primary/30">
                        {formData.role}
                      </span>
                      {academicData.college && (
                        <span className="text-xs text-slate-400 truncate max-w-[200px]">
                          • {academicData.college}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Profile Completion Circular Indicator */}
                <div className="flex flex-col items-center">
                  <div className="relative w-12 h-12 flex items-center justify-center">
                    <svg className="w-12 h-12 -rotate-90" viewBox="0 0 36 36">
                      <path
                        className="text-slate-800"
                        strokeWidth="3.5"
                        stroke="currentColor"
                        fill="none"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                      />
                      <path
                        className="text-primary"
                        strokeDasharray={`${calculateCompletion()}, 100`}
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        stroke="currentColor"
                        fill="none"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                      />
                    </svg>
                    <span className="absolute text-[10px] font-black text-white font-mono">{calculateCompletion()}%</span>
                  </div>
                  <span className="text-[9px] uppercase font-bold text-slate-500 mt-1">Complete</span>
                </div>
              </div>

              {profileData.skills.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-4 pt-3 border-t border-white/5">
                  {profileData.skills.slice(0, 6).map((s) => (
                    <span key={s} className="px-2 py-0.5 rounded text-[10px] font-bold bg-white/5 text-slate-300 border border-white/5">
                      {s}
                    </span>
                  ))}
                  {profileData.skills.length > 6 && (
                    <span className="px-2 py-0.5 rounded text-[10px] text-slate-500">+{profileData.skills.length - 6} more</span>
                  )}
                </div>
              )}
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setCurrentStep(4)}
                className="px-5 py-3 rounded-xl border border-white/10 bg-slate-900/50 hover:bg-slate-800 text-slate-300 text-sm font-semibold flex items-center gap-1.5"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Back</span>
              </button>
              <button
                type="button"
                onClick={handleStep5Submit}
                disabled={loading}
                className="flex-1 btn-primary py-3.5 rounded-xl font-extrabold text-sm flex items-center justify-center gap-2 shadow-xl shadow-primary/30"
              >
                <CheckCircle2 className="h-5 w-5" />
                <span>{loading ? "Activating Account..." : "Complete Registration & Launch"}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* POST-REGISTRATION WELCOME MODAL */}
      {showWelcomeModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-card border border-primary/40 max-w-md w-full p-6 sm:p-8 rounded-2xl text-center space-y-5 animate-in fade-in zoom-in duration-300">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-primary to-secondary text-white flex items-center justify-center mx-auto shadow-2xl shadow-primary/40">
              <Trophy className="h-8 w-8" />
            </div>

            <div>
              <h3 className="text-2xl font-black text-white">Welcome to EventBuddy! 🚀</h3>
              <p className="text-xs text-slate-300 mt-2 leading-relaxed">
                Your profile has been created and your welcome email with platform resources is on its way. Ready to explore hackathons and build something groundbreaking?
              </p>
            </div>

            <div className="space-y-2.5 pt-2">
              <button
                onClick={handleFinishAndRedirect}
                className="w-full btn-primary py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2"
              >
                <span>Enter Dashboard & Start Tour</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Minimal Footer */}
      <div className="max-w-4xl mx-auto w-full text-center text-xs text-slate-500 z-10 mt-8">
        &copy; {new Date().getFullYear()} EventBuddy Platform. All rights reserved.
      </div>
    </div>
  );
};

export default MultiStepOnboarding;
