const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { AppError } = require("../utils/errorHandler");
const { normalizeRole } = require("../utils/rbac");

const protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith("Bearer")
  ) {
    try {
      token = req.headers.authorization.split(" ")[1];
      
      if (!token || token === "null" || token === "undefined") {
        return next(new AppError("Not authorized, please log in.", 401));
      }

      // Verify token
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      // Fetch user and exclude sensitive fields
      req.user = await User.findById(decoded.id).select(
        "-password -otp -otpExpiry -otpAttempts -otpLockUntil -resetPasswordToken -resetPasswordExpiry"
      );

      if (!req.user) {
        return next(new AppError("The user belonging to this token no longer exists.", 401));
      }

      if (!req.user.isVerified) {
        return next(new AppError("Please verify your account before accessing this resource.", 403));
      }

      next();
    } catch (error) {
      console.error("JWT auth error:", error);
      return next(new AppError("Not authorized, token expired or invalid.", 401));
    }
  } else {
    return next(new AppError("Not authorized, no token provided.", 401));
  }
};

const authorize = (...roles) => {
  const normalizedAllowed = new Set(roles.map(normalizeRole));
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError("User context missing. Not authorized.", 401));
    }

    const userRole = req.user.role;
    const normalizedUserRole = normalizeRole(userRole);
    if (!roles.includes(userRole) && !normalizedAllowed.has(normalizedUserRole)) {
      return next(
        new AppError(
          `User role '${req.user.role}' is not authorized to access this resource.`,
          403
        )
      );
    }
    next();
  };
};

/**
 * Optional authentication middleware:
 * If an Authorization Bearer token is provided, decodes and populates req.user.
 * If no token is provided, gracefully continues with req.user = null (guest).
 * If a Bearer token is provided but is invalid or expired, rejects with 401.
 */
const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader) {
      if (!authHeader.startsWith("Bearer ")) {
        return next(
          new AppError("Not authorized, invalid token provided.", 401)
        );
      }
      const rawToken = authHeader.slice(7).trim();
      if (!rawToken || rawToken === "null" || rawToken === "undefined") {
        return next(
          new AppError("Not authorized, invalid token provided.", 401)
        );
      }

      if (!process.env.JWT_SECRET) {
        return next(new AppError("JWT secret not configured.", 500));
      }

      let decoded;
      try {
        decoded = jwt.verify(rawToken, process.env.JWT_SECRET);
      } catch (jwtErr) {
        return next(
          new AppError("Not authorized, token expired or invalid.", 401)
        );
      }

      if (!decoded || !decoded.id) {
        return next(
          new AppError("Not authorized, token payload invalid.", 401)
        );
      }

      const user = await User.findById(decoded.id).select(
        "-password -otp -otpExpiry -otpAttempts -otpLockUntil -resetPasswordToken -resetPasswordExpiry"
      );
      if (!user) {
        return next(
          new AppError(
            "The user belonging to this token no longer exists.",
            401
          )
        );
      }
      if (!user.isVerified) {
        return next(
          new AppError(
            "Please verify your account before accessing this resource.",
            403
          )
        );
      }
      req.user = user;
    } else {
      req.user = null;
    }
    next();
  } catch (err) {
    next(err);
  }
};

module.exports = {
  protect,
  authorize,
  optionalAuth,
};
