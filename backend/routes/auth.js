const express = require("express");
const router = express.Router();
const User = require("../models/User");
const { protect } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const passport = require("../utils/passport");
const { sendOtpEmail, sendWelcomeEmail, sendPasswordResetEmail } = require("../utils/emailService");
const { getDashboardPathForRole } = require("../utils/authRedirects");
const { z } = require("zod");
const rateLimit = require("express-rate-limit");

// Auth Route Rate Limiter (sensitive auth write-routes in production)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 50, // 50 auth attempts per IP per window in production
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    // Completely bypass rate limiting in development or for local test traffic
    if (process.env.NODE_ENV !== "production") return true;
    const ip = req.ip || req.connection?.remoteAddress || "";
    return ip === "127.0.0.1" || ip === "::1" || ip.includes("127.0.0.1");
  },
  message: {
    success: false,
    message: "Too many auth attempts. Please try again after 15 minutes.",
  },
});

// Zod schemas for request validation
const registerSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters long"),
  email: z.string().email("Invalid email format"),
  phone: z.string().min(6, "Valid mobile number is required"),
  password: z.string().min(8, "Password must be at least 8 characters long")
    .regex(/[A-Z]/, "Password must contain at least 1 uppercase letter")
    .regex(/[0-9]/, "Password must contain at least 1 number")
    .regex(/[^A-Za-z0-9]/, "Password must contain at least 1 special character"),
  // Role is restricted to participant or organizer on self-registration
  // Privileged roles (admin, judge) must be provisioned by existing administrators
  role: z.enum(["organizer", "participant"]).default("participant")
});

const loginSchema = z.object({
  email: z.string().email("Invalid email format"),
  password: z.string().min(1, "Password is required")
});

const verifyOtpSchema = z.object({
  userId: z.string().min(1, "User ID is required"),
  otp: z.string().length(6, "OTP must be exactly 6 digits")
});

const verifyDualOtpSchema = z.object({
  userId: z.string().min(1, "User ID is required"),
  emailOtp: z.string().length(6, "Email OTP must be exactly 6 digits"),
  mobileOtp: z.string().length(6, "Mobile OTP must be exactly 6 digits").optional()
});

const resendOtpSchema = z.object({
  userId: z.string().min(1, "User ID is required")
});

// ==========================================
// 1.1 SOCIAL AUTHENTICATION (Google + Facebook)
// ==========================================

/**
 * Returns the frontend dashboard route for an authenticated user's role.
 */
const getDashboardRedirectPath = (role) => {
  if (role === "admin") return "/admin";
  if (role === "organizer") return "/organizer";
  return "/participant";
};

// @route   GET /api/auth/google
// @desc    Initiate Google OAuth flow
router.get("/google", (req, res, next) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return res.redirect(`${process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173"}/login?error=google_not_configured`);
  }
  passport.authenticate("google", { scope: ["profile", "email"], session: false })(req, res, next);
});

// @route   GET /api/auth/google/callback
// @desc    Google OAuth callback handler
router.get(
  "/google/callback",
  (req, res, next) => {
    passport.authenticate("google", { session: false }, (err, data) => {
      const clientUrl = process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173";
      if (err || !data) {
        return res.redirect(`${clientUrl}/login?error=${encodeURIComponent(err?.message || "google_auth_failed")}`);
      }

      const { user, isNew } = data;
      const token = user.generateJwt();

      if (isNew || !user.isOnboardingComplete) {
        let nextStep = 1;
        if (!user.phone || !user.role) {
          nextStep = 1;
        } else if (process.env.SMS_ENABLED === "true" && !user.isMobileVerified) {
          nextStep = 2;
        } else if ((user.role === "participant" && !user.college) || (user.role === "organizer" && !user.organizationName)) {
          nextStep = 3;
        } else if (!user.skills || user.skills.length === 0) {
          nextStep = 4;
        } else {
          nextStep = 5;
        }
        return res.redirect(`${clientUrl}/onboarding?token=${token}&step=${nextStep}&role=${user.role}&provider=google`);
      }

      const redirectPath = getDashboardRedirectPath(user.role);
      return res.redirect(`${clientUrl}/login?token=${token}&redirect=${encodeURIComponent(redirectPath)}`);
    })(req, res, next);
  }
);

// @route   GET /api/auth/facebook
// @desc    Initiate Facebook OAuth flow
router.get("/facebook", (req, res, next) => {
  if (!process.env.FACEBOOK_APP_ID || !process.env.FACEBOOK_APP_SECRET) {
    return res.redirect(`${process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173"}/login?error=facebook_not_configured`);
  }
  passport.authenticate("facebook", { scope: ["email"], session: false })(req, res, next);
});

// @route   GET /api/auth/facebook/callback
// @desc    Facebook OAuth callback handler
router.get(
  "/facebook/callback",
  (req, res, next) => {
    passport.authenticate("facebook", { session: false }, (err, data) => {
      const clientUrl = process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173";
      if (err || !data) {
        return res.redirect(`${clientUrl}/login?error=${encodeURIComponent(err?.message || "facebook_auth_failed")}`);
      }

      const { user, isNew } = data;
      const token = user.generateJwt();

      if (isNew || !user.isOnboardingComplete) {
        let nextStep = 1;
        if (!user.phone || !user.role) {
          nextStep = 1;
        } else if (process.env.SMS_ENABLED === "true" && !user.isMobileVerified) {
          nextStep = 2;
        } else if ((user.role === "participant" && !user.college) || (user.role === "organizer" && !user.organizationName)) {
          nextStep = 3;
        } else if (!user.skills || user.skills.length === 0) {
          nextStep = 4;
        } else {
          nextStep = 5;
        }
        return res.redirect(`${clientUrl}/onboarding?token=${token}&step=${nextStep}&role=${user.role}&provider=facebook`);
      }

      const redirectPath = getDashboardRedirectPath(user.role);
      return res.redirect(`${clientUrl}/login?token=${token}&redirect=${encodeURIComponent(redirectPath)}`);
    })(req, res, next);
  }
);

// ==========================================
// 1.2 MULTI-STEP ONBOARDING REGISTRATION FLOW
// ==========================================

// @route   POST /api/auth/register (STEP 1: Basic Identity)
// @desc    Register a new user, generate dual OTP (Email + Mobile), proceed to Step 2
router.post("/register", authLimiter, async (req, res, next) => {
  try {
    const parseResult = registerSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const { name, email, phone, password, role } = parseResult.data;

    // Check if user already exists by email
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return next(new AppError("An account with this email already exists.", 400));
    }

    if (phone) {
      const existingPhone = await User.findOne({ phone });
      if (existingPhone) {
        return next(new AppError("An account with this phone number already exists.", 400));
      }
    }

    // Create user record in onboarding step 2 (Verification pending)
    const user = new User({
      name,
      email,
      phone,
      password,
      role,
      isVerified: false,
      isMobileVerified: false,
      onboardingStep: 2,
      isOnboardingComplete: false,
    });

    const emailOtp = user.generateOtp();
    const mobileOtp = user.generateMobileOtp();
    await user.save();

    // Send email OTP via futuristic template
    sendOtpEmail(user.email, emailOtp, user.name).catch(err => {
      console.error("[Auth] Nodemailer OTP sending error:", err);
    });

    const isSmsEnabled = process.env.SMS_ENABLED === "true";
    if (isSmsEnabled) {
      console.log(`[Auth/SMS] Mobile OTP for ${phone}: ${mobileOtp}`);
    }

    res.status(201).json({
      success: true,
      message: isSmsEnabled
        ? "Registration Step 1 completed. Verification OTPs sent to email and mobile."
        : "Registration Step 1 completed. Verification OTP sent to your email. (SMS verification is disabled/optional)",
      userId: user._id,
      email: user.email,
      phone: user.phone,
      step: 2,
      smsEnabled: isSmsEnabled,
      // For developer/demo convenience in local environments without paid SMS gateway:
      devMobileOtp: process.env.NODE_ENV !== "production" ? mobileOtp : undefined,
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/verify-dual-otp (STEP 2: Dual Verification)
// @desc    Verify both Email OTP and Mobile OTP, activate account, return session token for Step 3
router.post("/verify-dual-otp", authLimiter, async (req, res, next) => {
  try {
    const parseResult = verifyDualOtpSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const { userId, emailOtp, mobileOtp } = parseResult.data;
    const user = await User.findById(userId);

    if (!user) {
      return next(new AppError("User not found.", 404));
    }

    if (user.isLocked()) {
      const minutesRemaining = Math.ceil((user.otpLockUntil - new Date()) / (60 * 1000));
      return next(new AppError(`Account is locked due to too many failed OTP attempts. Retry in ${minutesRemaining} minutes.`, 403));
    }

    const isSmsEnabled = process.env.SMS_ENABLED === "true";
    const isEmailOtpValid = user.verifyOtp(emailOtp);
    let isMobileOtpValid = true;

    if (isSmsEnabled && user.phone) {
      isMobileOtpValid = mobileOtp ? user.verifyMobileOtp(mobileOtp) : false;
    } else if (mobileOtp && mobileOtp.trim()) {
      isMobileOtpValid = user.verifyMobileOtp(mobileOtp);
    }

    if (!isEmailOtpValid || !isMobileOtpValid) {
      user.incrementAttempts();
      await user.save();
      const failedType = !isEmailOtpValid && !isMobileOtpValid ? "Email & Mobile OTPs are" : !isEmailOtpValid ? "Email OTP is" : "Mobile OTP is";
      return next(new AppError(`${failedType} invalid or expired. ${5 - user.otpAttempts} attempts remaining.`, 400));
    }

    // Email verified & mobile verified if supplied or SMS active
    user.isVerified = true;
    if (isMobileOtpValid && mobileOtp) {
      user.isMobileVerified = true;
    }
    user.otp = null;
    user.otpExpiry = null;
    user.mobileOtp = null;
    user.mobileOtpExpiry = null;
    user.onboardingStep = 3;
    user.resetAttempts();
    user.calculateCompletionPercentage();
    await user.save();

    const token = user.generateJwt();

    res.status(200).json({
      success: true,
      message: "Identity verified successfully! Proceed to Step 3.",
      token,
      step: 3,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        authProvider: user.authProvider,
        isVerified: user.isVerified,
        isMobileVerified: user.isMobileVerified,
        onboardingStep: user.onboardingStep,
        isOnboardingComplete: user.isOnboardingComplete,
        profileCompletionPercentage: user.profileCompletionPercentage,
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/resend-dual-otp
// @desc    Resend both Email & Mobile OTPs with 120s timer support
router.post("/resend-dual-otp", authLimiter, async (req, res, next) => {
  try {
    const parseResult = resendOtpSchema.safeParse(req.body);
    if (!parseResult.success) {
      return next(new AppError("User ID is required.", 400));
    }

    const user = await User.findById(parseResult.data.userId);
    if (!user) return next(new AppError("User not found.", 404));

    if (user.isLocked()) {
      const minutesRemaining = Math.ceil((user.otpLockUntil - new Date()) / (60 * 1000));
      return next(new AppError(`Account locked. Try again in ${minutesRemaining} minutes.`, 403));
    }

    const emailOtp = user.generateOtp();
    const mobileOtp = user.generateMobileOtp();
    await user.save();

    sendOtpEmail(user.email, emailOtp, user.name).catch(err => {
      console.error("[Auth] Resend OTP email error:", err);
    });

    const isSmsEnabled = process.env.SMS_ENABLED === "true";
    if (isSmsEnabled) {
      console.log(`[Auth/SMS Resend] Mobile OTP for ${user.phone}: ${mobileOtp}`);
    }

    res.status(200).json({
      success: true,
      message: "New verification OTPs dispatched to your email and mobile.",
      smsEnabled: isSmsEnabled,
      devMobileOtp: process.env.NODE_ENV !== "production" ? mobileOtp : undefined,
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/onboarding/step1
// @desc    Save Identity, Role & Mobile for OAuth / Step 1 authenticated user
router.post("/onboarding/step1", protect, async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return next(new AppError("User not found.", 404));

    const { name, role, phone } = req.body;
    if (name?.trim()) user.name = name.trim();
    if (role && ["participant", "organizer"].includes(role)) user.role = role;

    if (phone?.trim()) {
      const cleanPhone = phone.trim();
      const existing = await User.findOne({ phone: cleanPhone, _id: { $ne: user._id } });
      if (existing) {
        return next(new AppError("This phone number is already registered to another account.", 400));
      }
      user.phone = cleanPhone;
    }

    const isSmsEnabled = process.env.SMS_ENABLED === "true";

    if (isSmsEnabled && user.phone && !user.isMobileVerified) {
      const mobileOtp = user.generateMobileOtp();
      user.onboardingStep = 2;
      await user.save();
      console.log(`[Auth/SMS] Mobile OTP for ${user.phone}: ${mobileOtp}`);

      return res.status(200).json({
        success: true,
        step: 2,
        smsEnabled: true,
        message: "Role & phone saved. Verification SMS sent to your mobile.",
        user,
      });
    }

    user.onboardingStep = 3;
    user.calculateCompletionPercentage();
    await user.save();

    res.status(200).json({
      success: true,
      step: 3,
      smsEnabled: false,
      message: "Step 1 identity details saved successfully.",
      user,
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/onboarding/step3
// @desc    Save Academic Details (Participant) or Organization Details (Organizer)
router.post("/onboarding/step3", protect, async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return next(new AppError("User not found.", 404));

    // Allow updating role if explicitly passed
    const { role } = req.body;
    if (role && ["participant", "organizer"].includes(role)) {
      user.role = role;
    }

    // Determine effective role from user record or payload fields
    const isOrganizer = user.role === "organizer" || Boolean(req.body.organizationName);
    user.role = isOrganizer ? "organizer" : "participant";

    if (isOrganizer) {
      const { organizationName, organizationType, organizationWebsite, designation, city, state, country, gstNumber } = req.body;
      if (!organizationName?.trim()) {
        return next(new AppError("Organization name is required.", 400));
      }
      user.organizationName = organizationName.trim();
      if (organizationType) user.organizationType = organizationType;
      if (organizationWebsite) user.organizationWebsite = organizationWebsite.trim();
      if (designation) user.designation = designation.trim();
      if (city) user.city = city.trim();
      if (state) user.state = state.trim();
      if (country) user.country = country.trim();
      if (gstNumber) user.gstNumber = gstNumber.trim();
    } else {
      const { degree, branch, college, yearOfStudy, graduationYear, city, state, country } = req.body;
      if (!college?.trim()) {
        return next(new AppError("College or University name is required.", 400));
      }
      user.college = college.trim();
      if (degree) user.degree = degree.trim();
      if (branch) user.branch = branch.trim();
      if (yearOfStudy) user.yearOfStudy = yearOfStudy.trim();
      if (graduationYear) user.graduationYear = parseInt(graduationYear, 10) || null;
      if (city) user.city = city.trim();
      if (state) user.state = state.trim();
      if (country) user.country = country.trim();
    }

    user.onboardingStep = 4;
    user.calculateCompletionPercentage();
    await user.save();

    res.status(200).json({
      success: true,
      message: "Step 3 details saved successfully.",
      step: 4,
      profileCompletionPercentage: user.profileCompletionPercentage,
      user
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/onboarding/step4
// @desc    Save Professional Profile, Skills & Domains (Participant) or Description & Socials (Organizer)
router.post("/onboarding/step4", protect, async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return next(new AppError("User not found.", 404));

    if (user.role === "organizer") {
      const { organizationDescription, socialLinks, previousEventsCount, expectedMonthlyEvents } = req.body;
      if (organizationDescription) user.organizationDescription = organizationDescription.trim();
      if (socialLinks) user.socialLinks = { ...user.socialLinks, ...socialLinks };
      if (previousEventsCount !== undefined) user.previousEventsCount = parseInt(previousEventsCount, 10) || 0;
      if (expectedMonthlyEvents) user.expectedMonthlyEvents = expectedMonthlyEvents;
    } else {
      const { linkedinUrl, githubUrl, portfolioUrl, skills, domainInterests, lookingForTeam, bio } = req.body;
      if (linkedinUrl) user.linkedinUrl = linkedinUrl.trim();
      if (githubUrl) user.githubUrl = githubUrl.trim();
      if (portfolioUrl) user.portfolioUrl = portfolioUrl.trim();
      if (Array.isArray(skills)) user.skills = skills;
      if (Array.isArray(domainInterests)) user.domainInterests = domainInterests;
      if (lookingForTeam !== undefined) user.lookingForTeam = !!lookingForTeam;
      if (bio) user.bio = bio.trim().slice(0, 250);
    }

    user.onboardingStep = 5;
    user.calculateCompletionPercentage();
    await user.save();

    res.status(200).json({
      success: true,
      message: "Step 4 details saved successfully.",
      step: 5,
      profileCompletionPercentage: user.profileCompletionPercentage,
      user
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/onboarding/step5 (Complete Onboarding)
// @desc    Upload profile photo, finalize onboarding, send Futuristic Welcome Email
router.post("/onboarding/step5", protect, async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return next(new AppError("User not found.", 404));

    const { avatar } = req.body;
    if (avatar) user.avatar = avatar;

    user.isOnboardingComplete = true;
    user.onboardingStep = 5;
    user.calculateCompletionPercentage();
    await user.save();

    // Trigger Futuristic Welcome Email
    sendWelcomeEmail(user.email, user.name, user.role).catch(err => {
      console.error("[Auth] Welcome email sending error:", err);
    });

    res.status(200).json({
      success: true,
      message: "Onboarding complete! Welcome to EventBuddy.",
      isOnboardingComplete: true,
      profileCompletionPercentage: user.profileCompletionPercentage,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        isVerified: user.isVerified,
        isMobileVerified: user.isMobileVerified,
        isOnboardingComplete: user.isOnboardingComplete,
        profileCompletionPercentage: user.profileCompletionPercentage,
        college: user.college,
        degree: user.degree,
        organizationName: user.organizationName,
        skills: user.skills,
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/verify-otp
// @desc    Verify registration OTP and activate user
router.post("/verify-otp", authLimiter, async (req, res, next) => {
  try {
    const parseResult = verifyOtpSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const { userId, otp } = parseResult.data;
    const user = await User.findById(userId);

    if (!user) {
      return next(new AppError("User not found.", 404));
    }

    // Check Lockout
    if (user.isLocked()) {
      const minutesRemaining = Math.ceil((user.otpLockUntil - new Date()) / (60 * 1000));
      return next(new AppError(`Account is temporarily locked due to too many failed OTP attempts. Try again in ${minutesRemaining} minutes.`, 403));
    }

    // If cooldown elapsed but lock exists in DB, clean it
    if (user.otpLockUntil && user.otpLockUntil <= new Date()) {
      user.resetAttempts();
    }

    const isMatch = user.verifyOtp(otp);

    if (!isMatch) {
      user.incrementAttempts();
      await user.save();

      if (user.isLocked()) {
        return next(new AppError("Too many failed attempts. Account has been locked for 15 minutes.", 403));
      }

      return next(new AppError(`Invalid OTP. You have ${5 - user.otpAttempts} attempts remaining.`, 400));
    }

    // OTP matches: Activate user
    user.isVerified = true;
    user.otp = null;
    user.otpExpiry = null;
    user.resetAttempts();
    await user.save();

    const token = user.generateJwt();

    res.status(200).json({
      success: true,
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        isVerified: user.isVerified
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/resend-otp
// @desc    Generate a new OTP and email it
router.post("/resend-otp", authLimiter, async (req, res, next) => {
  try {
    const parseResult = resendOtpSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const { userId } = parseResult.data;
    const user = await User.findById(userId);

    if (!user) {
      return next(new AppError("User not found.", 404));
    }

    // Check Lockout
    if (user.isLocked()) {
      const minutesRemaining = Math.ceil((user.otpLockUntil - new Date()) / (60 * 1000));
      return next(new AppError(`Account is temporarily locked. Please wait ${minutesRemaining} minutes before requesting a new OTP.`, 403));
    }

    // Reset lock state if expired
    if (user.otpLockUntil && user.otpLockUntil <= new Date()) {
      user.resetAttempts();
    }

    const rawOtp = user.generateOtp();
    await user.save();

    // Send email
    sendOtpEmail(user.email, rawOtp, user.name).catch(err => {
      console.error("Nodemailer OTP sending error:", err);
    });

    res.status(200).json({
      success: true,
      message: "A new OTP code has been dispatched to your email."
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/login
// @desc    Log in verified user and return JWT
router.post("/login", authLimiter, async (req, res, next) => {
  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const { email, password } = parseResult.data;
    const user = await User.findOne({ email });

    if (!user) {
      return next(new AppError("Invalid email or password.", 400));
    }

    // Check if account was registered via OAuth without a local password
    if (user.authProvider && user.authProvider !== "local" && !user.password) {
      const provider = user.authProvider.charAt(0).toUpperCase() + user.authProvider.slice(1);
      return next(new AppError(`This account was registered using ${provider}. Please sign in using the "Continue with ${provider}" button.`, 400));
    }

    // Verify password
    const isPasswordCorrect = await user.comparePassword(password);
    if (!isPasswordCorrect) {
      return next(new AppError("Invalid email or password.", 400));
    }

    // Check if account is verified
    if (!user.isVerified) {
      // Trigger new OTP verification email automatically
      const rawOtp = user.generateOtp();
      await user.save();

      sendOtpEmail(user.email, rawOtp, user.name).catch(err => {
        console.error("Nodemailer login-otp sending error:", err);
      });

      return res.status(403).json({
        success: false,
        requiresVerification: true,
        userId: user._id,
        message: "Your account is not verified. A verification code has been sent to your email."
      });
    }

    // Update last login timestamp
    user.lastLogin = new Date();
    await user.save();

    const token = user.generateJwt();

    res.status(200).json({
      success: true,
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        isVerified: user.isVerified
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/auth/me
// @desc    Fetch currently authenticated user credentials + stats
router.get("/me", protect, async (req, res, next) => {
  try {
    const Registration = require("../models/Registration");
    const Event = require("../models/Event");

    let eventsCount = 0;
    let enrolledEvents = [];

    if (req.user.role === "organizer" || req.user.role === "admin") {
      eventsCount = await Event.countDocuments({ organizer: req.user._id });
      const createdEvents = await Event.find({ organizer: req.user._id }).select("title category status eventStart").sort({ createdAt: -1 }).limit(5);
      enrolledEvents = createdEvents.map(e => ({
        id: e._id,
        title: e.title,
        category: e.category,
        status: e.status,
        date: e.eventStart
      }));
    } else {
      const regs = await Registration.find({ participant: req.user._id, status: "registered" }).populate("event", "title category status eventStart").sort({ createdAt: -1 }).limit(5);
      eventsCount = regs.length;
      enrolledEvents = regs.filter(r => r.event).map(r => ({
        id: r.event._id,
        title: r.event.title,
        category: r.event.category,
        status: r.event.status,
        date: r.event.eventStart
      }));
    }

    res.status(200).json({
      success: true,
      user: {
        id: req.user._id,
        name: req.user.name,
        email: req.user.email,
        phone: req.user.phone,
        role: req.user.role,
        avatar: req.user.avatar,
        bio: req.user.bio,
        authProvider: req.user.authProvider,
        isVerified: req.user.isVerified,
        isMobileVerified: req.user.isMobileVerified,
        onboardingStep: req.user.onboardingStep,
        isOnboardingComplete: req.user.isOnboardingComplete,
        profileCompletionPercentage: req.user.profileCompletionPercentage,
        degree: req.user.degree,
        branch: req.user.branch,
        college: req.user.college,
        yearOfStudy: req.user.yearOfStudy,
        graduationYear: req.user.graduationYear,
        organizationName: req.user.organizationName,
        organizationType: req.user.organizationType,
        organizationWebsite: req.user.organizationWebsite,
        designation: req.user.designation,
        skills: req.user.skills || [],
        domainInterests: req.user.domainInterests || [],
        linkedinUrl: req.user.linkedinUrl,
        githubUrl: req.user.githubUrl,
        portfolioUrl: req.user.portfolioUrl,
        lookingForTeam: req.user.lookingForTeam,
        city: req.user.city,
        state: req.user.state,
        country: req.user.country,
        eventsCount,
        enrolledEvents,
        smsEnabled: process.env.SMS_ENABLED === "true",
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   PUT /api/auth/profile
// @desc    Update rich profile details
router.put("/profile", protect, async (req, res, next) => {
  try {
    const {
      name, phone, avatar, bio,
      course, branch, college, studyYear, graduationYear, cgpa,
      companyName, companyType, designation, companyWebsite,
      skills, domainInterests,
      linkedinUrl, githubUrl, portfolioUrl,
      lookingForTeam, city, state, country
    } = req.body;

    const user = await User.findById(req.user._id);
    if (!user) {
      return next(new AppError("User not found.", 404));
    }

    if (name) user.name = name;
    if (phone !== undefined) user.phone = phone;
    if (avatar !== undefined) user.avatar = avatar;
    if (bio !== undefined) user.bio = bio;

    // Participant academic
    if (course !== undefined) user.course = course;
    if (branch !== undefined) user.branch = branch;
    if (college !== undefined) user.college = college;
    if (studyYear !== undefined) user.studyYear = studyYear;
    if (graduationYear !== undefined) user.graduationYear = graduationYear;
    if (cgpa !== undefined) user.cgpa = cgpa;

    // Organizer details
    if (companyName !== undefined) user.companyName = companyName;
    if (companyType !== undefined) user.companyType = companyType;
    if (designation !== undefined) user.designation = designation;
    if (companyWebsite !== undefined) user.companyWebsite = companyWebsite;

    // Skills & domain
    if (Array.isArray(skills)) user.skills = skills;
    if (Array.isArray(domainInterests)) user.domainInterests = domainInterests;

    // Professional URLs
    if (linkedinUrl !== undefined) user.linkedinUrl = linkedinUrl;
    if (githubUrl !== undefined) user.githubUrl = githubUrl;
    if (portfolioUrl !== undefined) user.portfolioUrl = portfolioUrl;
    if (lookingForTeam !== undefined) user.lookingForTeam = Boolean(lookingForTeam);

    // Location
    if (city !== undefined) user.city = city;
    if (state !== undefined) user.state = state;
    if (country !== undefined) user.country = country;

    // Recalculate completion
    if (typeof user.calculateCompletionPercentage === "function") {
      user.calculateCompletionPercentage();
    }

    await user.save();

    res.status(200).json({
      success: true,
      message: "Profile updated successfully!",
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        bio: user.bio,
        college: user.college,
        course: user.course,
        branch: user.branch,
        studyYear: user.studyYear,
        graduationYear: user.graduationYear,
        cgpa: user.cgpa,
        companyName: user.companyName,
        companyType: user.companyType,
        designation: user.designation,
        companyWebsite: user.companyWebsite,
        skills: user.skills,
        domainInterests: user.domainInterests,
        linkedinUrl: user.linkedinUrl,
        githubUrl: user.githubUrl,
        portfolioUrl: user.portfolioUrl,
        lookingForTeam: user.lookingForTeam,
        city: user.city,
        state: user.state,
        country: user.country,
        profileCompletionPercentage: user.profileCompletionPercentage,
        isVerified: user.isVerified
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/forgot-password
// @desc    Generate password reset token and email it to user
router.post("/forgot-password", authLimiter, async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) {
      return next(new AppError("Email is required.", 400));
    }

    const user = await User.findOne({ email });
    if (!user) {
      return next(new AppError("User not found.", 404));
    }

    // Generate token
    const crypto = require("crypto");
    const rawToken = crypto.randomBytes(32).toString("hex");

    // Hash it for DB storage
    const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");
    user.resetPasswordToken = hashedToken;
    user.resetPasswordExpiry = new Date(Date.now() + 30 * 60 * 1000); // 30 mins

    await user.save();

    // Send email
    const frontendUrl = process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173";
    const resetUrl = `${frontendUrl}/reset-password?token=${rawToken}&email=${encodeURIComponent(user.email)}`;

    await sendPasswordResetEmail(user.email, user.name, resetUrl);

    res.status(200).json({
      success: true,
      message: "Password reset instructions have been sent to your email."
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/auth/reset-password
// @desc    Verify reset token and update password
router.post("/reset-password", authLimiter, async (req, res, next) => {
  try {
    const { token, email, newPassword } = req.body;
    if (!token || !email || !newPassword) {
      return next(new AppError("Token, email, and new password are required.", 400));
    }

    if (newPassword.length < 6) {
      return next(new AppError("Password must be at least 6 characters long.", 400));
    }

    // Hash token to match DB
    const crypto = require("crypto");
    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

    const user = await User.findOne({
      email,
      resetPasswordToken: hashedToken,
      resetPasswordExpiry: { $gt: new Date() }
    });

    if (!user) {
      return next(new AppError("Invalid or expired password reset token.", 400));
    }

    // Save password (pre-save hook will hash it automatically)
    user.password = newPassword;
    user.resetPasswordToken = null;
    user.resetPasswordExpiry = null;

    await user.save();

    res.status(200).json({
      success: true,
      message: "Password updated successfully. You can now log in with your new password."
    });
  } catch (err) {
    next(err);
  }
});
// @route GET /api/auth/users/:userId/public
router.get("/users/:userId/public", async (req, res, next) => {
  try {
    const user = await User.findById(req.params.userId).select("name email avatar bio skills lookingForTeam role createdAt");
    if (!user) return next(new AppError("User not found.", 404));
    res.status(200).json({ success: true, user });
  } catch (err) { next(err); }
});

// @route GET /api/auth/users/:userId/history
router.get("/users/:userId/history", protect, async (req, res, next) => {
  try {
    const Registration = require("../models/Registration");
    const regs = await Registration.find({ participant: req.params.userId })
      .populate("event", "title category status eventStart bannerUrl")
      .sort({ registeredAt: -1 }).limit(10);
    res.status(200).json({ success: true, registrations: regs });
  } catch (err) { next(err); }
});

module.exports = router;
