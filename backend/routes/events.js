const express = require("express");
const router = express.Router();
const Event = require("../models/Event");
const Track = require("../models/Track");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { validateEvaluationCriteria } = require("../utils/rubricResolver");
const { parsePaginationParam } = require("../utils/pagination");
const { z } = require("zod");
const { getMaxTokens } = require("../utils/aiConfig");
const rateLimit = require("express-rate-limit");
const User = require("../models/User");
const emailService = require("../utils/emailService");
const { MAX_TEAM_SIZE } = require("../constants/teamSize");
const {
  promoteWaitlistedRegistrations,
  updateEventWithCapacityGuard,
} = require("../utils/waitlistService");
const EventAudit = require("../models/EventAudit");
const {
  AUDIT_ACTIONS,
  AUDIT_ALLOWLIST,
  recordEventAudit,
} = require("../utils/eventAuditService");
const { parsePaginationQuery } = require("../utils/pagination");

const NEARBY_RESULTS_LIMIT = 100;
const DEFAULT_DISCOVERY_PAGE_SIZE = 10;
const MAX_DISCOVERY_PAGE_SIZE = 50;
const PUBLIC_DISCOVERY_STATUSES = new Set(["published", "ongoing", "completed"]);
const PUBLIC_DISCOVERY_CATEGORIES = new Set(Event.schema.path("category").enumValues);
const NEARBY_SORT_DATE_FIELDS = {
  "event-start": "eventStart",
  "registration-close": "registrationEnd",
};
const NEARBY_SORTS = new Set(["distance", ...Object.keys(NEARBY_SORT_DATE_FIELDS)]);

function compareEventIds(a, b) {
  return String(a._id).localeCompare(String(b._id));
}

function compareNearbyEvents(sort) {
  const dateField = NEARBY_SORT_DATE_FIELDS[sort];
  if (!dateField) {
    return (a, b) => (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0) || compareEventIds(a, b);
  }
  return (a, b) => {
    const aTime = a[dateField] ? new Date(a[dateField]).getTime() : NaN;
    const bTime = b[dateField] ? new Date(b[dateField]).getTime() : NaN;
    const aHasDate = Number.isFinite(aTime);
    const bHasDate = Number.isFinite(bTime);
    if (aHasDate && bHasDate && aTime !== bTime) return aTime - bTime;
    if (aHasDate !== bHasDate) return aHasDate ? -1 : 1;
    return compareEventIds(a, b);
  };
}

// MongoDB sorts null/missing dates before real dates, so date ordering needs an
// explicit missing-date flag to place undated events last before the limit.
function nearbyDateSortStages(dateField) {
  return [
    {
      $addFields: {
        __nearbySortDateMissing: {
          $cond: [{ $eq: [{ $type: `$${dateField}` }, "date"] }, 0, 1],
        },
      },
    },
    { $sort: { __nearbySortDateMissing: 1, [dateField]: 1, _id: 1 } },
    { $limit: NEARBY_RESULTS_LIMIT },
    { $project: { __nearbySortDateMissing: 0 } },
  ];
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Counts tracks for many events with one grouped query instead of one
 * countDocuments call per event. Returns a Map of event id string -> count.
 */
async function getTrackCountsByEvent(eventIds) {
  const counts = new Map();
  if (eventIds.length === 0) return counts;

  const rows = await Track.aggregate([
    { $match: { event: { $in: eventIds } } },
    { $group: { _id: "$event", count: { $sum: 1 } } },
  ]);
  for (const row of rows) {
    counts.set(String(row._id), row.count);
  }
  return counts;
}

async function notifyPromotedWaitlistRegistrations(registrations, eventTitle) {
  for (const registration of registrations) {
    const recipients =
      registration.registrationType === "team" && Array.isArray(registration.teamMembers)
        ? registration.teamMembers
        : [await User.findById(registration.participant).select("name email")];

    const notified = new Set();
    for (const recipient of recipients.filter(Boolean)) {
      const email = String(recipient.email || "").trim().toLowerCase();
      if (!email || notified.has(email)) continue;
      notified.add(email);

      try {
        await emailService.sendWaitlistPromotionEmail(
          email,
          recipient.name || "Participant",
          eventTitle,
          registration.teamName || ""
        );
      } catch (mailErr) {
        console.error("Failed to send waitlist promotion email:", mailErr?.message || mailErr);
      }
    }
  }
}

// Rate limiter for expensive AI generation calls (production protection with local bypass)
const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // 20 blueprint generations per IP per window
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    if (process.env.NODE_ENV !== "production") return true;
    const ip = req.ip || req.connection?.remoteAddress || "";
    return ip === "127.0.0.1" || ip === "::1" || ip.includes("127.0.0.1");
  },
  message: {
    success: false,
    message: "Too many AI generation requests. Please try again after 15 minutes.",
  },
});

// Drafts and cancelled events need not have a participant destination.
function validateEventDestination({ eventType, status, location, virtualLink }) {
  if (!PUBLIC_DISCOVERY_STATUSES.has(status)) return null;
  if (["physical", "hybrid"].includes(eventType) && !location?.trim()) {
    return "location: A venue is required for physical and hybrid events.";
  }
  if (["virtual", "hybrid"].includes(eventType)) {
    try {
      const value = virtualLink?.trim();
      if (!value || !/^https?:\/\//i.test(value)) throw new Error("Invalid URL");
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol) || !url.hostname) throw new Error("Invalid URL");
    } catch {
      return "virtualLink: A valid HTTP or HTTPS join URL is required for virtual and hybrid events.";
    }
  }
  return null;
}

// Zod validation schema for Event payload
const eventValidationSchema = z.object({
  title: z.string().min(3, "Title must be at least 3 characters long"),
  description: z.string().min(10, "Description must be at least 10 characters long"),
  category: z.enum(["hackathon", "seminar", "conference", "workshop", "competition", "other"]),
  eventType: z.enum(["virtual", "physical", "hybrid"]),
  location: z.string().optional().default(""),
  locationGeo: z.object({
    type: z.literal("Point").optional().default("Point"),
    coordinates: z.tuple([
      z.number().min(-180, "Longitude must be between -180 and 180").max(180, "Longitude must be between -180 and 180"),
      z.number().min(-90, "Latitude must be between -90 and 90").max(90, "Latitude must be between -90 and 90"),
    ]),
  }).optional(),
  virtualLink: z.string().optional().default(""),
  registrationStart: z.string().nullable().optional(),
  registrationEnd: z.string().nullable().optional(),
  eventStart: z.string().min(1, "Event start date is required"),
  eventEnd: z.string().min(1, "Event end date is required"),
  submissionDeadline: z.string().nullable().optional(),
  // null / 0 mean unlimited capacity; negative values are never valid.
  maxParticipants: z
    .number()
    .int("Maximum participants must be a whole number")
    .min(0, "Maximum participants cannot be negative")
    .nullable()
    .optional(),
  status: z.enum(["draft", "published", "ongoing", "completed", "cancelled"]).optional().default("draft"),
  visibility: z.enum(["public", "private"]).optional().default("public"),
  allowSolo: z.boolean().optional().default(true),
  allowTeam: z.boolean().optional().default(true),
  minTeamSize: z.number().int("Minimum team size must be a whole number").min(1, "Minimum team size must be at least 1").optional().default(1),
  maxTeamSize: z.number().int("Maximum team size must be a whole number").min(1, "Maximum team size must be at least 1").max(MAX_TEAM_SIZE, `Maximum team size cannot exceed ${MAX_TEAM_SIZE}`).optional().default(4)
}).refine(data => {
  const start = new Date(data.eventStart);
  const end = new Date(data.eventEnd);
  return start < end;
}, {
  message: "Event end date must be after event start date",
  path: ["eventEnd"]
}).refine(data => {
  if (data.registrationStart && data.registrationEnd) {
    const rStart = new Date(data.registrationStart);
    const rEnd = new Date(data.registrationEnd);
    return rStart < rEnd;
  }
  return true;
}, {
  message: "Registration end date must be after registration start date",
  path: ["registrationEnd"]
}).refine(data => {
  if (data.registrationEnd && data.eventStart) {
    const rEnd = new Date(data.registrationEnd);
    const start = new Date(data.eventStart);
    return rEnd <= start;
  }
  return true;
}, {
  message: "Registration end date must be before or equal to event start date",
  path: ["registrationEnd"]
}).refine(data => {
  if (data.submissionDeadline && data.eventEnd) {
    const subDead = new Date(data.submissionDeadline);
    const end = new Date(data.eventEnd);
    return subDead <= end;
  }
  return true;
}, {
  message: "Submission deadline must occur before the event end date",
  path: ["submissionDeadline"]
}).refine(data => {
  return data.allowSolo || data.allowTeam;
}, {
  message: "You must allow either Solo or Team participation",
  path: ["allowSolo"]
});

// @route   POST /api/events
// @desc    Create a new event (Organizer only)
router.post("/", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const parseResult = eventValidationSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => `${err.path.join(".")}: ${err.message}`).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const destinationError = validateEventDestination(parseResult.data);
    if (destinationError) return next(new AppError(destinationError, 400));

    const eventData = {
      ...parseResult.data,
      organizer: req.user._id,
      // Parse ISO Date strings
      registrationStart: parseResult.data.registrationStart ? new Date(parseResult.data.registrationStart) : null,
      registrationEnd: parseResult.data.registrationEnd ? new Date(parseResult.data.registrationEnd) : null,
      eventStart: new Date(parseResult.data.eventStart),
      eventEnd: new Date(parseResult.data.eventEnd),
      submissionDeadline: parseResult.data.submissionDeadline ? new Date(parseResult.data.submissionDeadline) : null,
    };

    const newEvent = await Event.create(eventData);
    await recordEventAudit({
      actorId: req.user._id,
      eventId: newEvent._id,
      action: AUDIT_ACTIONS.CREATED,
      before: null,
      after: newEvent,
      fields: AUDIT_ALLOWLIST,
    });
    res.status(201).json({
      success: true,
      event: newEvent
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/events
// @desc    Retrieve public events by status (Guest & Public access)
router.get("/", async (req, res, next) => {
  try {
    const { category, search, status } = req.query;

    const pageParam = parsePaginationParam(req.query.page, "Page", { defaultValue: 1 });
    if (pageParam.error) return next(new AppError(pageParam.error, 400));

    const limitParam = parsePaginationParam(req.query.limit, "Limit", {
      defaultValue: DEFAULT_DISCOVERY_PAGE_SIZE,
      max: MAX_DISCOVERY_PAGE_SIZE,
    });
    if (limitParam.error) return next(new AppError(limitParam.error, 400));

    const page = pageParam.value;
    const limit = limitParam.value;
    const skip = (page - 1) * limit;

    if (status !== undefined && typeof status !== "string") {
      return next(new AppError("Status must be a string.", 400));
    }

    if (category !== undefined && typeof category !== "string") {
      return next(new AppError("Category must be a string.", 400));
    }

    if (search !== undefined && typeof search !== "string") {
      return next(new AppError("Search must be a string.", 400));
    }

    const normalizedStatus = status?.toLowerCase();
    if (normalizedStatus && normalizedStatus !== "all" && !PUBLIC_DISCOVERY_STATUSES.has(normalizedStatus)) {
      return next(new AppError("Invalid status. Must be published, ongoing, or completed.", 400));
    }

    const normalizedCategory = category?.toLowerCase();
    if (normalizedCategory && normalizedCategory !== "all" && !PUBLIC_DISCOVERY_CATEGORIES.has(normalizedCategory)) {
      return next(new AppError("Invalid category.", 400));
    }

    const query = {
      status: normalizedStatus === "all" ? { $in: ["published", "ongoing", "completed"] } : normalizedStatus || "published",
      visibility: "public",
    };

    if (normalizedCategory && normalizedCategory !== "all") {
      query.category = { $eq: normalizedCategory };
    }

    if (search) {
      query.title = new RegExp(escapeRegex(search), "i");
    }

    const totalCount = await Event.countDocuments(query);
    const events = await Event.find(query)
      .populate("organizer", "name avatar email")
      .sort({ eventStart: 1 })
      .skip(skip)
      .limit(limit);

    const trackCounts = await getTrackCountsByEvent(events.map((event) => event._id));
    const eventsWithTrackCount = events.map((event) => ({
      ...event.toObject(),
      trackCount: trackCounts.get(String(event._id)) || 0,
    }));

    res.status(200).json({
      success: true,
      events: eventsWithTrackCount,
      totalPages: Math.ceil(totalCount / limit),
      currentPage: page,
      totalCount
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/events/organizer/stats
// @desc    Retrieve aggregated metrics for organizer command center
router.get("/organizer/stats", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const Registration = require("../models/Registration");
    const Submission = require("../models/Submission");

    const events = await Event.find({ organizer: req.user._id });
    const eventIds = events.map(e => e._id);

    const [totalRegistrations, liveEventsCount, pendingReviews, screeningPendingCount] = await Promise.all([
      Registration.countDocuments({ event: { $in: eventIds }, status: "registered" }),
      Event.countDocuments({ organizer: req.user._id, status: { $in: ["published", "ongoing"] } }),
      Submission.countDocuments({ event: { $in: eventIds }, status: { $in: ["submitted", "under_review"] } }),
      Submission.countDocuments({ event: { $in: eventIds }, status: "screening_pending" }),
    ]);

    res.status(200).json({
      success: true,
      stats: {
        totalEvents: events.length,
        totalRegistrations,
        liveEvents: liveEventsCount,
        pendingReviews,
        screeningQueue: screeningPendingCount,
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/events/nearby
// @desc    Find events near geolocation coordinates with radius filter & distance calculation
router.get("/nearby", async (req, res, next) => {
  try {
    const hasLat = req.query.lat !== undefined && req.query.lat !== "";
    const hasLng = req.query.lng !== undefined && req.query.lng !== "";
    const lat = hasLat ? Number(req.query.lat) : NaN;
    const lng = hasLng ? Number(req.query.lng) : NaN;

    if (hasLat !== hasLng) {
      return next(new AppError("Both lat and lng query parameters are required together.", 400));
    }

    if (hasLat && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
      return next(new AppError("Invalid latitude. Must be between -90 and 90.", 400));
    }
    if (hasLng && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
      return next(new AppError("Invalid longitude. Must be between -180 and 180.", 400));
    }

    const hasRadius = req.query.radius !== undefined && req.query.radius !== "";
    const radiusKm = hasRadius ? Number(req.query.radius) : 50;
    const radiusMeters = radiusKm * 1000;
    if (!Number.isFinite(radiusMeters) || radiusKm <= 0) {
      return next(new AppError("Invalid radius. Must be a positive number.", 400));
    }

    const { category, status, search, sort } = req.query;
    if ((category !== undefined && typeof category !== "string") ||
        (status !== undefined && typeof status !== "string") ||
        (search !== undefined && typeof search !== "string")) {
      return next(new AppError("Category, status, and search must be strings.", 400));
    }
    const normalizedSort = sort === undefined ? undefined : typeof sort === "string" ? sort.trim().toLowerCase() : null;
    if (normalizedSort !== undefined && !NEARBY_SORTS.has(normalizedSort)) {
      return next(new AppError("Invalid sort. Must be distance, event-start, or registration-close.", 400));
    }
    // Distance remains the default for coordinate queries. Without coordinates
    // there is no distance to rank by, so the previous _id order is preserved
    // unless a date sort was requested explicitly.
    const effectiveSort = normalizedSort ?? (hasLat ? "distance" : undefined);
    const sortDateField = NEARBY_SORT_DATE_FIELDS[effectiveSort];

    const normalizedStatus = status?.toLowerCase();
    if (normalizedStatus && normalizedStatus !== "all" && !PUBLIC_DISCOVERY_STATUSES.has(normalizedStatus)) {
      return next(new AppError("Invalid status. Must be published, ongoing, or completed.", 400));
    }
    const normalizedCategory = category?.toLowerCase();
    const query = {
      visibility: "public",
      status: normalizedStatus === "all" ? { $in: ["published", "ongoing", "completed"] } : normalizedStatus ? { $eq: normalizedStatus } : { $in: ["published", "ongoing"] },
    };

    if (normalizedCategory && normalizedCategory !== "all") {
      query.category = { $eq: normalizedCategory };
    }
    if (search) {
      query.title = { $regex: search, $options: "i" };
    }

    if (!hasLat) {
      let events;
      if (sortDateField) {
        events = await Event.aggregate([
          { $match: query },
          ...nearbyDateSortStages(sortDateField),
        ]);
        await Event.populate(events, { path: "organizer", select: "name email" });
      } else {
        events = await Event.find(query)
          .sort({ _id: 1 })
          .limit(NEARBY_RESULTS_LIMIT)
          .populate("organizer", "name email")
          .lean();
      }
      return res.status(200).json({
        success: true,
        count: events.length,
        sort: effectiveSort ?? "distance",
        events: events.map((event) => ({ ...event, distanceKm: null })),
      });
    }

    const geoNearStage = {
      $geoNear: {
        near: { type: "Point", coordinates: [lng, lat] },
        key: "locationGeo",
        spherical: true,
        distanceField: "distanceMeters",
        maxDistance: radiusMeters,
        query: {
          ...query,
          // Older records without an event type are treated as physical events.
          eventType: { $in: ["physical", "hybrid", null] },
          "locationGeo.coordinates": { $exists: true, $ne: [0, 0] },
        },
      },
    };
    // For date sorts, ordering (with undated events last) happens inside each
    // query before its limit, so a soon-starting event is not crowded out by
    // nearer or lower-_id events. Virtual events keep bypassing the radius.
    const [locatedEvents, virtualEvents] = await Promise.all([
      Event.aggregate([
        geoNearStage,
        ...(sortDateField
          ? nearbyDateSortStages(sortDateField)
          : [{ $sort: { distanceMeters: 1, _id: 1 } }, { $limit: NEARBY_RESULTS_LIMIT }]),
      ]),
      sortDateField
        ? Event.aggregate([
            { $match: { ...query, eventType: "virtual" } },
            ...nearbyDateSortStages(sortDateField),
          ])
        : Event.find({ ...query, eventType: "virtual" })
            .sort({ _id: 1 })
            .limit(NEARBY_RESULTS_LIMIT)
            .lean(),
    ]);

    const nearbyEvents = locatedEvents
      .concat(virtualEvents.map((event) => ({ ...event, distanceMeters: 0 })))
      .sort(compareNearbyEvents(effectiveSort))
      .slice(0, NEARBY_RESULTS_LIMIT)
      .map(({ distanceMeters, ...event }) => ({ ...event, distanceKm: Math.round(distanceMeters / 100) / 10 }));

    await Event.populate(nearbyEvents, { path: "organizer", select: "name email" });

    res.status(200).json({
      success: true,
      count: nearbyEvents.length,
      sort: effectiveSort,
      userLocation: { lat, lng, radiusKm },
      events: nearbyEvents,
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/events/organizer
// @desc    Retrieve events created by the logged in organizer (Organizer only)
router.get("/organizer", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const events = await Event.find({ organizer: req.user._id }).sort({ createdAt: -1 });
    res.status(200).json({
      success: true,
      events,
    });
  } catch (err) {
    next(err);
  }
});

// Registration states that mean a participant is still taking part in an event
// (same set the registration routes treat as blocking a new registration).
const ACTIVE_REGISTRATION_STATUSES = ["pending", "registered", "waitlisted"];

/**
 * Filter for registrations that mean the user has already joined an event: an active
 * registration they lead, or an active registration listing them as an accepted team
 * member (matched by user id or email). Cancelled registrations and pending or declined
 * team invitations do not count.
 */
function joinedEventRegistrationFilter(user) {
  const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  return {
    status: { $in: ACTIVE_REGISTRATION_STATUSES },
    $or: [
      { participant: user._id },
      {
        teamMembers: {
          $elemMatch: {
            status: "accepted",
            $or: [{ user: user._id }, ...(email ? [{ email }] : [])],
          },
        },
      },
    ],
  };
}

// @route   GET /api/events/recommended
// @desc    AI-powered event recommendations for a participant based on their skills
router.get("/recommended", protect, authorize("participant"), async (req, res, next) => {
  try {
    const User = require("../models/User");
    const user = await User.findById(req.user._id);
    const skills = user?.skills || [];
    
    // Find published events the user has not already joined (as leader or accepted team member)
    const Registration = require("../models/Registration");
    const registeredEventIds = await Registration.distinct("event", joinedEventRegistrationFilter(req.user));
    
    const events = await Event.find({
      status: { $in: ["published", "ongoing"] },
      visibility: "public",
      _id: { $nin: registeredEventIds }
    }).populate("organizer", "name").limit(20);
    
    // Simple skill-based scoring: match skills to event category/description
    const scored = events.map(ev => {
      const evText = `${ev.title} ${ev.description} ${ev.category}`.toLowerCase();
      const score = skills.reduce((s, skill) => s + (evText.includes(skill.toLowerCase()) ? 1 : 0), 0);
      return { ...ev.toObject(), relevanceScore: score };
    });
    
    const sorted = scored.sort((a, b) => b.relevanceScore - a.relevanceScore).slice(0, 6);
    
    res.status(200).json({ success: true, events: sorted });
  } catch (err) { next(err); }
});

// @route   GET /api/events/:id/audit
// @desc    Retrieve paginated event configuration history (owner/admin only)
router.get("/:id/audit", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.id).select("organizer");
    if (!event) return next(new AppError("Event not found.", 404));
    if (
      req.user.role !== "admin" &&
      event.organizer.toString() !== req.user._id.toString()
    ) {
      return next(new AppError("Not authorized to view this event history.", 403));
    }

    const pagination = parsePaginationQuery(req.query, {
      defaultLimit: 20,
      maxLimit: 100,
      maxOffset: 10000,
    });
    if (pagination.error) return next(new AppError(pagination.error, 400));

    const eventId = event._id;
    const [totalCount, entries] = await Promise.all([
      EventAudit.countDocuments({ event: eventId }),
      EventAudit.find({ event: eventId })
        .sort({ timestamp: -1, _id: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
    ]);

    const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / pagination.limit);
    res.status(200).json({
      success: true,
      history: entries.map((entry) => ({
        id: String(entry._id),
        actorId: String(entry.actor),
        eventId: String(entry.event),
        action: entry.action,
        timestamp: entry.timestamp,
        changes: entry.changes,
      })),
      totalCount,
      totalPages,
      currentPage: pagination.page,
      limit: pagination.limit,
      hasMore: pagination.page < totalPages,
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/events/:id
// @desc    Retrieve single event details by ID
router.get("/:id", async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.id).populate("organizer", "name email avatar");
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    // Enforce consistent access control for draft, cancelled, and private events
    if (
      event.status === "draft" ||
      event.status === "cancelled" ||
      event.visibility === "private"
    ) {
      const jwt = require("jsonwebtoken");
      const User = require("../models/User");
      const Registration = require("../models/Registration");
      const authHeader = req.headers.authorization;
      let viewer = null;

      if (authHeader) {
        if (!authHeader.startsWith("Bearer ")) {
          return next(new AppError("Not authorized, invalid token provided.", 401));
        }
        const rawToken = authHeader.slice(7).trim();
        if (!rawToken || rawToken === "null" || rawToken === "undefined") {
          return next(new AppError("Not authorized, invalid token provided.", 401));
        }
        try {
          const decoded = jwt.verify(rawToken, process.env.JWT_SECRET);
          if (decoded?.id) {
            viewer = await User.findById(decoded.id).select("_id role email isVerified");
          }
        } catch (_) {
          return next(new AppError("Not authorized, token expired or invalid.", 401));
        }
      }

      const verifiedViewer = viewer && viewer.isVerified !== false ? viewer : null;
      const isAdmin = verifiedViewer?.role === "admin";
      const organizerId = event.organizer?._id || event.organizer;
      const isOwner =
        verifiedViewer &&
        organizerId &&
        verifiedViewer._id.toString() === organizerId.toString();

      if (event.status === "draft") {
        if (!isAdmin && !isOwner) {
          return next(new AppError("Access denied to this draft event resource.", 403));
        }
      } else {
        const isJudge =
          verifiedViewer &&
          Array.isArray(event.judges) &&
          event.judges.some(
            (j) =>
              (j.user && j.user.toString() === verifiedViewer._id.toString()) ||
              (verifiedViewer.email &&
                j.email &&
                j.email.toLowerCase() === verifiedViewer.email.toLowerCase())
          );

        let isRegistered = false;
        if (verifiedViewer && !isAdmin && !isOwner && !isJudge) {
          const reg = await Registration.findOne({
            event: event._id,
            $or: [
              { participant: verifiedViewer._id },
              { teamMembers: { $elemMatch: { user: verifiedViewer._id, status: "accepted" } } },
              ...(verifiedViewer.email
                ? [{ teamMembers: { $elemMatch: { user: null, email: verifiedViewer.email.toLowerCase(), status: "accepted" } } }]
                : []),
            ],
            status: "registered",
          });

          isRegistered = !!reg;
        }

        if (!isAdmin && !isOwner && !isJudge && !isRegistered) {
          const isCancelled = event.status === "cancelled";
          const msg = isCancelled
            ? "Forbidden: Cancelled events are only accessible to organizers and confirmed attendees."
            : "Access denied to this private event resource.";
          return next(
            new AppError(msg, isCancelled || verifiedViewer ? 403 : 401)
          );
        }
      }
    }

    res.status(200).json({ success: true, event });
  } catch (err) {
    next(err);
  }
});

// @route   PUT /api/events/:id
// @desc    Update an existing event (Organizer only, owner check)
router.put("/:id", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    let event = await Event.findById(req.params.id);
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("You do not have permission to update this event.", 403));
    }

    const parseResult = eventValidationSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => `${err.path.join(".")}: ${err.message}`).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const { status, ...eventDetails } = parseResult.data;
    const destinationError = validateEventDestination({
      ...eventDetails,
      status: req.body.status === undefined ? event.status : status,
    });
    if (destinationError) return next(new AppError(destinationError, 400));
    const updatedData = {
      ...eventDetails,
      ...(req.body.status === undefined ? {} : { status }),
      registrationStart: parseResult.data.registrationStart ? new Date(parseResult.data.registrationStart) : null,
      registrationEnd: parseResult.data.registrationEnd ? new Date(parseResult.data.registrationEnd) : null,
      eventStart: new Date(parseResult.data.eventStart),
      eventEnd: new Date(parseResult.data.eventEnd),
      submissionDeadline: parseResult.data.submissionDeadline ? new Date(parseResult.data.submissionDeadline) : null,
    };

    const updateResult = await updateEventWithCapacityGuard({
      event,
      updatedData,
      populate: { path: "organizer", select: "name email avatar" },
    });

    if (updateResult.conflict) {
      const minCap = updateResult.minimumAllowedCapacity;
      const msg = `Cannot reduce maxParticipants below occupied seats (${minCap} currently registered). Minimum allowed capacity is ${minCap}.`;
      return next(
        new AppError(msg, 409, [
          {
            field: "maxParticipants",
            message: msg,
            minimumAllowedCapacity: minCap,
          },
        ])
      );
    }

    const updatedEvent = updateResult.event;
    await recordEventAudit({
      actorId: req.user._id,
      eventId: updatedEvent._id,
      action: AUDIT_ACTIONS.UPDATED,
      before: event,
      after: updatedEvent,
      fields: Object.keys(updatedData),
    });

    // Capacity increases may make queued solo or team registrations eligible.
    try {
      const promoted = await promoteWaitlistedRegistrations(updatedEvent._id);
      await notifyPromotedWaitlistRegistrations(promoted, updatedEvent.title);
    } catch (promotionErr) {
      // Keep the successful event update independent from notification/promotion retries.
      console.error("Waitlist promotion after event update failed:", promotionErr);
    }

    // Reconcile live socket subscriptions against updated status/visibility
    try {
      const { reconcileEventSockets } = require("../socket");
      if (typeof reconcileEventSockets === "function") {
        await reconcileEventSockets(updatedEvent._id);
      }
    } catch (revErr) {
      console.error("Socket reconciliation error on event update:", revErr);
    }

    res.status(200).json({
      success: true,
      event: updatedEvent
    });
  } catch (err) {
    next(err);
  }
});

// @route   DELETE /api/events/:id
// @desc    Delete an event (Organizer only, owner check)
router.delete("/:id", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.id);
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    // Owner check (or system admin)
    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("You do not have permission to delete this event.", 403));
    }

    const { deleteEvent } = require("../utils/eventDeletionService");
    await deleteEvent(req.params.id);

    // Revoke any connected sockets still subscribed to the deleted event or its community
    try {
      const { reconcileEventSockets } = require("../socket");
      if (typeof reconcileEventSockets === "function") {
        await reconcileEventSockets(req.params.id);
      }
    } catch (revErr) {
      console.error("Socket reconciliation error on event delete:", revErr);
    }

    res.status(200).json({
      success: true,
      message: "Event and all associated records deleted. Uploaded asset cleanup is queued for retry if the storage provider is temporarily unavailable.",
    });
  } catch (err) {
    next(err);
  }
});

//
// @route   PUT /api/events/:id/status
// @desc    Quick update status (Organizer only, owner check)
router.put("/:id/status", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const { status } = req.body;
    const allowedStatuses = ["draft", "published", "ongoing", "completed", "cancelled"];
    if (!status || !allowedStatuses.includes(status)) {
      return next(
        new AppError(`Status must be one of: ${allowedStatuses.join(", ")}`, 400)
      );
    }

    const event = await Event.findById(req.params.id);
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    // Owner check
    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("You do not have permission to update this event.", 403));
    }

    const destinationError = validateEventDestination({
      eventType: event.eventType,
      location: event.location,
      virtualLink: event.virtualLink,
      status,
    });
    if (destinationError) return next(new AppError(destinationError, 400));

    const previousStatus = event.status;
    event.status = status;
    await event.save();
    await recordEventAudit({
      actorId: req.user._id,
      eventId: event._id,
      action: AUDIT_ACTIONS.STATUS_CHANGED,
      before: { status: previousStatus },
      after: { status },
      fields: ["status"],
    });

    // Reconcile live socket subscriptions after status change
    try {
      const { reconcileEventSockets } = require("../socket");
      if (typeof reconcileEventSockets === "function") {
        await reconcileEventSockets(event._id);
      }
    } catch (revErr) {
      console.error("Socket reconciliation error on event status change:", revErr);
    }

    res.status(200).json({
      success: true,
      event
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/events/ai-generate-idea
// @desc    Generate interactive hackathon blueprint using OpenRouter AI
router.post("/ai-generate-idea", aiLimiter, async (req, res, next) => {
  try {
    const openRouterClient = require("../utils/openRouterClient");
    const { topic, category } = req.body;
    
    if (!topic) {
      return next(new AppError("Topic or theme is required.", 400));
    }

    const systemPrompt = `
You are a world-class hackathon architect. Based on the user's theme/topic, generate an exciting, modern hackathon blueprint.
Return a raw JSON object (no markdown code blocks, no extra text) matching this format:
{
  "title": "<Catchy Hackathon Name>",
  "tagline": "<1-line inspiring slogan>",
  "description": "<2-sentence description of the challenge>",
  "suggestedCategory": "<Category like AI/ML, Web3, FinTech, Healthcare, Open Innovation>",
  "tracks": [
    {
      "name": "<Track 1 Name>",
      "problemStatement": "<Concise track objective>",
      "techStack": ["<Tech 1>", "<Tech 2>", "<Tech 3>"]
    },
    {
      "name": "<Track 2 Name>",
      "problemStatement": "<Concise track objective>",
      "techStack": ["<Tech 1>", "<Tech 2>", "<Tech 3>"]
    }
  ],
  "recommendedPrizes": ["<Prize 1>", "<Prize 2>"],
  "proTips": ["<Tip for organizers>", "<Tip for participants>"]
}
`;

    const userPrompt = `Theme: ${topic}\nPreferred Category: ${category || "General Tech"}`;

    let aiResponse;
    try {
      aiResponse = await openRouterClient.chat.completions.create({
        model: "openai/gpt-4o-mini",
        max_tokens: getMaxTokens(1500),
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        response_format: { type: "json_object" }
      });
    } catch (aiErr) {
      const status = aiErr?.status || aiErr?.response?.status;
      if (status === 402) return next(new AppError("AI credits exhausted. Please top up your OpenRouter balance.", 402));
      if (status === 429) return next(new AppError("AI rate limit reached. Please try again in a moment.", 429));
      if (aiErr.code === "ECONNABORTED" || aiErr.code === "ETIMEDOUT") return next(new AppError("AI request timed out. Please try again.", 504));
      return next(aiErr);
    }

    const content = aiResponse.choices[0].message.content;
    const cleanedJson = content.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
    const result = JSON.parse(cleanedJson);

    res.status(200).json({
      success: true,
      idea: result
    });
  } catch (err) {
    next(err);
  }
});


// @route   POST /api/events/:id/banner
// @desc    Upload an event banner image (Organizer only, owner check)
router.post("/:id/banner", protect, authorize("organizer", "admin"), (() => {
  const { bannerUpload, validateImageContent } = require("../middlewares/fileUpload");
  return [bannerUpload.single("banner"), validateImageContent];
})(), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.id);
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("You do not have permission to manage this event.", 403));
    }

    if (!req.file) {
      return next(new AppError("Please upload a banner image file.", 400));
    }

    const storageService = require("../utils/storageService");
    const oldBannerUrl = event.bannerUrl;

    // Upload new banner first so existing asset is preserved if upload fails
    const bannerUrl = await storageService.upload(req.file, "banners");

    try {
      const previousBannerUrl = event.bannerUrl;
      event.bannerUrl = bannerUrl;
      await event.save();
      await recordEventAudit({
        actorId: req.user._id,
        eventId: event._id,
        action: AUDIT_ACTIONS.BANNER_UPDATED,
        before: { bannerUrl: previousBannerUrl },
        after: { bannerUrl },
        fields: ["bannerUrl"],
      });
    } catch (saveErr) {
      await storageService.delete(bannerUrl).catch((delErr) => {
        console.error("Failed to clean up orphaned banner upload:", delErr?.message || delErr);
      });
      throw saveErr;
    }

    // Delete old banner only after the database record safely points to the new banner
    if (oldBannerUrl && oldBannerUrl !== bannerUrl) {
      await storageService.delete(oldBannerUrl).catch((err) => {
        console.error("Failed to delete old banner from storage:", err?.message || err);
      });
    }

    res.status(200).json({
      success: true,
      message: "Event banner uploaded successfully!",
      event: {
        id: event._id,
        title: event.title,
        bannerUrl: event.bannerUrl
      }
    });
  } catch (err) {
    next(err);
  }
});

// @route   PUT /api/events/:id/evaluation-criteria
// @desc    Set custom evaluation rubric/criteria for an event (Organizer only)
router.put("/:id/evaluation-criteria", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.id);
    if (!event) return next(new AppError("Event not found.", 404));
    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to update this event.", 403));
    }

    const { criteria } = req.body;
    const validation = validateEvaluationCriteria(criteria, { allowEmpty: true });
    if (!validation.valid) {
      return next(new AppError(validation.errorMessage, 400));
    }

    const previousCriteria = event.evaluationCriteria;
    event.evaluationCriteria = validation.criteria;
    await event.save();
    await recordEventAudit({
      actorId: req.user._id,
      eventId: event._id,
      action: AUDIT_ACTIONS.RUBRIC_UPDATED,
      before: { evaluationCriteria: previousCriteria },
      after: { evaluationCriteria: event.evaluationCriteria },
      fields: ["evaluationCriteria"],
    });

    res.status(200).json({ success: true, evaluationCriteria: event.evaluationCriteria });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/events/:id/judges
// @desc    Add a judge to an event (Organizer only)
router.post("/:id/judges", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.id);
    if (!event) return next(new AppError("Event not found.", 404));
    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to manage judges for this event.", 403));
    }

    const { email, name } = req.body;
    if (!email) return next(new AppError("Judge email is required.", 400));

    // Prevent duplicates
    const alreadyAdded = event.judges.some(j => j.email === email.toLowerCase());
    if (alreadyAdded) return next(new AppError("This judge is already added to this event.", 400));

    // Try to find existing user
    const User = require("../models/User");
    const existingUser = await User.findOne({ email: email.toLowerCase() });

    const previousJudges = event.judges.map((judge) => judge.toObject ? judge.toObject() : judge);
    event.judges.push({
      user: existingUser?._id || null,
      email: email.toLowerCase(),
      name: name || existingUser?.name || email,
      invitedAt: new Date()
    });
    await event.save();
    await recordEventAudit({
      actorId: req.user._id,
      eventId: event._id,
      action: AUDIT_ACTIONS.JUDGE_ADDED,
      before: { judges: previousJudges },
      after: { judges: event.judges },
      fields: ["judges"],
    });

    res.status(200).json({ success: true, judges: event.judges });
  } catch (err) {
    next(err);
  }
});

// @route   DELETE /api/events/:id/judges/:email
// @desc    Remove a judge from an event (Organizer only)
router.delete("/:id/judges/:email", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.id);
    if (!event) return next(new AppError("Event not found.", 404));
    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to manage judges for this event.", 403));
    }

    const previousJudges = event.judges.map((judge) => judge.toObject ? judge.toObject() : judge);
    event.judges = event.judges.filter(j => j.email !== decodeURIComponent(req.params.email));
    await event.save();
    await recordEventAudit({
      actorId: req.user._id,
      eventId: event._id,
      action: AUDIT_ACTIONS.JUDGE_REMOVED,
      before: { judges: previousJudges },
      after: { judges: event.judges },
      fields: ["judges"],
    });

    try {
      const { reconcileEventSockets } = require("../socket");
      if (typeof reconcileEventSockets === "function") {
        await reconcileEventSockets(event._id);
      }
    } catch (revErr) {
      console.error("Socket reconciliation error on judge removal:", revErr);
    }

    res.status(200).json({ success: true, judges: event.judges });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.ACTIVE_REGISTRATION_STATUSES = ACTIVE_REGISTRATION_STATUSES;
module.exports.joinedEventRegistrationFilter = joinedEventRegistrationFilter;
module.exports.DEFAULT_DISCOVERY_PAGE_SIZE = DEFAULT_DISCOVERY_PAGE_SIZE;
module.exports.MAX_DISCOVERY_PAGE_SIZE = MAX_DISCOVERY_PAGE_SIZE;
