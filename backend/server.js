if (require.main === module) require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { configureMongoSanitization } = require("./middlewares/mongoSanitization");
const { errorHandler } = require("./utils/errorHandler");
const { validatePort } = require("./utils/envConfig");

const http = require("http");
const passport = require("./utils/passport");
const { startRoundLifecycle } = require("./utils/roundLifecycle");
const { initSocket } = require("./socket");
const { UPLOADS_DIRECTORY } = require("./utils/localStoragePaths");
const { migrateSubmissionUniqueIndexes } = require("./utils/submissionIndexes");

const app = express();

// Trust reverse proxies (Vite, Nginx, Render, Railway, Vercel)
app.set("trust proxy", 1);

// Initialize Passport
app.use(passport.initialize());

// Set security HTTP headers
app.use(helmet());

// Limit JSON payload size to 10mb
app.use(express.json({ limit: "10mb" }));

// Validate critical configuration on startup in production
if (require.main === module && process.env.NODE_ENV === "production") {
  const missing = [];
  if (!process.env.JWT_SECRET) missing.push("JWT_SECRET");
  if (!process.env.MONGO_URI && !process.env.MONGODB_URI) missing.push("MONGO_URI or MONGODB_URI");
  if (missing.length > 0) {
    console.error(`[FATAL] Missing required production environment variables: ${missing.join(", ")}`);
    process.exit(1);
  }
}


// Enable CORS for client domain requests
const clientUrl = process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173";
app.use(
  cors({
    origin: clientUrl,
    credentials: true,
  })
);

// Prevent NoSQL query injection without overwriting Express 5's query getter.
configureMongoSanitization(app);

// Global API Rate Limiter (Production DoS protection with local development bypass)
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // 1000 requests per IP per window in production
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
    message: "Too many requests from this IP. Please try again after 15 minutes.",
  },
});

// Apply global rate limiter on all /api routes
app.use("/api", globalLimiter);

// Serve uploaded files statically
app.use("/uploads", express.static(UPLOADS_DIRECTORY));

// Mount API Routes
app.use("/api/auth", require("./routes/auth"));
app.use("/api/events", require("./routes/events"));
app.use("/api/tracks", require("./routes/tracks"));
app.use("/api/registrations", require("./routes/registrations"));
app.use("/api/submissions", require("./routes/submissions"));
app.use("/api/forms", require("./routes/forms"));
app.use("/api/email-scheduler", require("./routes/emailScheduler"));
app.use("/api/email-preferences", require("./routes/emailPreferences"));
app.use("/api/matching", require("./routes/matching"));
app.use("/api/admin", require("./routes/admin"));
app.use("/api/scheduling", require("./routes/scheduling"));
app.use("/api/rounds", require("./routes/rounds"));
app.use("/api/announcements", require("./routes/announcements"));
app.use("/api/community", require("./routes/community"));
app.use("/api/notifications", require("./routes/notifications"));

const { livenessHandler, createReadinessHandler } = require("./utils/healthCheck");

// Healthcheck Routes (liveness + dependency-aware readiness)
app.get("/api/health", livenessHandler);
app.get("/api/health/ready", createReadinessHandler());

// Live Platform Stats (Public)
app.get("/api/stats", async (req, res) => {
  try {
    const User = require("./models/User");
    const Event = require("./models/Event");
    const Submission = require("./models/Submission");

    const [userCount, eventCount, submissionCount] = await Promise.all([
      User.countDocuments({ isVerified: true }),
      Event.countDocuments({ status: { $in: ["published", "ongoing", "completed"] } }),
      Submission.countDocuments()
    ]);

    res.status(200).json({
      success: true,
      stats: {
        users: userCount,
        events: eventCount,
        submissions: submissionCount
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, stats: { users: 0, events: 0, submissions: 0 } });
  }
});

// Capture non-existent routes
app.use((req, res, next) => {
  const { AppError } = require("./utils/errorHandler");
  next(new AppError(`Cannot find endpoint ${req.originalUrl} on this server.`, 404));
});

// Global Error Handler Middleware
app.use(errorHandler);

function startServer() {
  // Validate PORT configuration before establishing DB connection or listening
  let PORT;
  try {
    PORT = validatePort(process.env.PORT);
  } catch (err) {
    console.error(`[FATAL] ${err.message}`);
    process.exit(1);
  }

  const server = http.createServer(app);
  // Initialize Socket.io. When configured, Redis must be ready before accepting traffic.
  const socketServer = initSocket(server);
  socketServer.redisReady.catch((err) => {
    console.error("[FATAL] Socket.IO Redis adapter initialization failed:", err);
  });

  require("./utils/emailCron"); // Start cron on boot
  require("./utils/eventAssetCleanupCron"); // Retry external assets left by event deletion
  require("./utils/announcementEmailSender"); // Resume unfinished announcement email deliveries

  // Establish database connection and start Express port listener
  const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/EventBuddy";

  mongoose
    .connect(MONGO_URI)
    .then(async () => {
      await socketServer.redisReady;
      // The round-scoped unique indexes are the final guard against duplicate submissions,
      // so a failed migration must stop startup before any request is accepted.
      let droppedLegacyIndexes;
      try {
        ({ droppedLegacyIndexes } = await migrateSubmissionUniqueIndexes());
      } catch (indexErr) {
        throw new Error(`[FATAL] Submission index migration failed; refusing to start: ${indexErr?.message || indexErr}`, { cause: indexErr });
      }
      if (droppedLegacyIndexes.length) {
        console.log(`[Startup] Replaced legacy one-submission-per-event indexes (${droppedLegacyIndexes.join(", ")}) with round-scoped indexes.`);
      }
      startRoundLifecycle(socketServer);
      require("./utils/waitlistSweeper").startWaitlistSweeper();
      console.log("Connected successfully to MongoDB Atlas.");
      server.listen(PORT, () => {
        console.log(`Server listening on port ${PORT} [Mode: ${process.env.NODE_ENV || 'development'}]`);
      });
    })
    .catch((err) => {
      console.error("Application startup failure:", err);
      process.exit(1);
    });
}

if (require.main === module) startServer();

module.exports = app;
