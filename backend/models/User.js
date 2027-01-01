const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      trim: true,
      lowercase: true,
    },
    phone: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },
    password: {
      type: String,
      required: function () {
        return this.authProvider === "local";
      },
    },
    role: {
      type: String,
      enum: [
        "organizer",
        "participant",
        "judge",
        "admin",
        "super_admin",
        "vendor",
        "speaker",
        "attendee",
      ],
      default: "participant",
    },
    organization: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      default: null,
      index: true,
    },
    avatar: {
      type: String,
      default: "",
    },
    authProvider: {
      type: String,
      enum: ["local", "google", "facebook"],
      default: "local",
    },
    providerId: {
      type: String,
      default: null,
    },
    providerAccessToken: {
      type: String,
      default: null,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    isMobileVerified: {
      type: Boolean,
      default: false,
    },
    otp: {
      type: String,
      default: null,
    },
    otpExpiry: {
      type: Date,
      default: null,
    },
    mobileOtp: {
      type: String,
      default: null,
    },
    mobileOtpExpiry: {
      type: Date,
      default: null,
    },
    otpAttempts: {
      type: Number,
      default: 0,
    },
    otpLockUntil: {
      type: Date,
      default: null,
    },
    resetPasswordToken: {
      type: String,
      default: null,
    },
    resetPasswordExpiry: {
      type: Date,
      default: null,
    },
    lastLogin: {
      type: Date,
      default: null,
    },
    // Onboarding & Profile Completion
    onboardingStep: {
      type: Number,
      default: 1,
    },
    isOnboardingComplete: {
      type: Boolean,
      default: false,
    },
    profileCompletionPercentage: {
      type: Number,
      default: 20,
    },
    // Participant Academic Details
    degree: {
      type: String,
      default: "",
      trim: true,
    },
    branch: {
      type: String,
      default: "",
      trim: true,
    },
    college: {
      type: String,
      default: "",
      trim: true,
    },
    yearOfStudy: {
      type: String,
      default: "",
      trim: true,
    },
    cgpa: {
      type: String,
      default: "",
      trim: true,
    },
    graduationYear: {
      type: Number,
      default: null,
    },
    city: {
      type: String,
      default: "",
      trim: true,
    },
    state: {
      type: String,
      default: "",
      trim: true,
    },
    country: {
      type: String,
      default: "India",
      trim: true,
    },
    // Participant Professional Profile
    linkedinUrl: {
      type: String,
      default: "",
      trim: true,
    },
    githubUrl: {
      type: String,
      default: "",
      trim: true,
    },
    portfolioUrl: {
      type: String,
      default: "",
      trim: true,
    },
    skills: {
      type: [String],
      default: [],
    },
    domainInterests: {
      type: [String],
      default: [],
    },
    bio: {
      type: String,
      default: "",
      maxlength: 250,
      trim: true,
    },
    experienceLevel: {
      type: String,
      enum: ["beginner", "intermediate", "expert"],
      default: "beginner",
    },
    lookingForTeam: {
      type: Boolean,
      default: false,
    },
    preferredRole: {
      type: String,
      enum: ["developer", "designer", "pm", "data_scientist", "other"],
      default: "developer",
    },
    // Organizer Specific Details
    organizationName: {
      type: String,
      default: "",
      trim: true,
    },
    organizationType: {
      type: String,
      enum: ["startup", "college", "company", "ngo", "government", "other", ""],
      default: "",
    },
    organizationWebsite: {
      type: String,
      default: "",
      trim: true,
    },
    designation: {
      type: String,
      default: "",
      trim: true,
    },
    gstNumber: {
      type: String,
      default: "",
      trim: true,
    },
    organizationDescription: {
      type: String,
      default: "",
      trim: true,
    },
    socialLinks: {
      twitter: { type: String, default: "" },
      linkedin: { type: String, default: "" },
      instagram: { type: String, default: "" },
    },
    previousEventsCount: {
      type: Number,
      default: 0,
    },
    expectedMonthlyEvents: {
      type: String,
      default: "1-2",
    },
  },
  {
    timestamps: true,
  }
);

// Hash password before saving if modified
userSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();
  try {
    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (err) {
    next(err);
  }
});

// Compare input password with hashed database password
userSchema.methods.comparePassword = async function (candidatePassword) {
  if (!this.password || !candidatePassword) {
    return false;
  }
  return await bcrypt.compare(candidatePassword, this.password);
};

// Generate JWT token for user session
userSchema.methods.generateJwt = function () {
  return jwt.sign({ id: this._id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "7d",
  });
};

// Generate random 6-digit OTP, store hashed copy, set expiry, and reset attempts
userSchema.methods.generateOtp = function () {
  const rawOtp = Math.floor(100000 + Math.random() * 900000).toString();
  
  // Hash OTP for storage
  this.otp = crypto.createHash("sha256").update(rawOtp).digest("hex");
  this.otpExpiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes from now
  this.otpAttempts = 0;
  this.otpLockUntil = null;
  
  return rawOtp;
};

// Verify entered OTP
userSchema.methods.verifyOtp = function (enteredOtp) {
  if (!this.otp || !this.otpExpiry || this.otpExpiry < new Date()) {
    return false;
  }
  const hashedInput = crypto.createHash("sha256").update(enteredOtp).digest("hex");
  return this.otp === hashedInput;
};

// Check if OTP attempts are locked out
userSchema.methods.isLocked = function () {
  return Boolean(this.otpLockUntil && this.otpLockUntil > new Date());
};

// Increment invalid OTP entries, triggering lockout if max reached
userSchema.methods.incrementAttempts = function () {
  this.otpAttempts += 1;
  if (this.otpAttempts >= 5) {
    this.otpLockUntil = new Date(Date.now() + 15 * 60 * 1000); // 15 mins lock
    this.otpAttempts = 0; // Reset counter for next lockout cycle
  }
};

// Clear failed OTP attempts and any expired lockout state.
userSchema.methods.resetAttempts = function () {
  this.otpAttempts = 0;
  this.otpLockUntil = null;
};

// Generate random 6-digit Mobile OTP
userSchema.methods.generateMobileOtp = function () {
  const rawOtp = Math.floor(100000 + Math.random() * 900000).toString();
  this.mobileOtp = crypto.createHash("sha256").update(rawOtp).digest("hex");
  this.mobileOtpExpiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
  return rawOtp;
};

// Verify entered Mobile OTP
userSchema.methods.verifyMobileOtp = function (enteredOtp) {
  if (!this.mobileOtp || !this.mobileOtpExpiry || this.mobileOtpExpiry < new Date()) {
    return false;
  }
  const hashedInput = crypto.createHash("sha256").update(enteredOtp).digest("hex");
  return this.mobileOtp === hashedInput;
};

// Calculate profile completion percentage dynamically
userSchema.methods.calculateCompletionPercentage = function () {
  let score = 20; // Base: email registered & verified

  if (this.isMobileVerified || this.phone) score += 15;
  if (this.avatar) score += 15;

  if (this.role === "organizer") {
    if (this.organizationName) score += 15;
    if (this.organizationType) score += 10;
    if (this.organizationDescription) score += 15;
    if (this.designation) score += 10;
  } else {
    if (this.college && this.degree) score += 15;
    if (this.skills && this.skills.length > 0) score += 15;
    if (this.linkedinUrl || this.githubUrl || this.portfolioUrl) score += 10;
    if (this.bio) score += 10;
  }

  this.profileCompletionPercentage = Math.min(100, score);
  return this.profileCompletionPercentage;
};

module.exports = mongoose.model("User", userSchema);
