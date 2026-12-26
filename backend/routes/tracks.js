const express = require("express");
const router = express.Router();
const Track = require("../models/Track");
const Event = require("../models/Event");
const Submission = require("../models/Submission");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { z } = require("zod");

// Zod schemas for Track requests
const createTrackSchema = z.object({
  eventId: z.string().min(1, "Event ID is required"),
  name: z.string().min(2, "Track name must be at least 2 characters long"),
  description: z.string().optional().default("")
});

const updateTrackSchema = z.object({
  name: z.string().min(2, "Track name must be at least 2 characters long").optional(),
  description: z.string().optional()
});

// Helper: Allow admins or the event's owning organizer
const checkEventOwnership = async (eventId, user) => {
  const event = await Event.findById(eventId);
  if (!event || !user) return false;
  return user.role === "admin" ||
    (user.role === "organizer" && event.organizer?.toString() === user._id?.toString());
};

// @route   POST /api/tracks
// @desc    Add a track to an event (Admin or owning organizer)
router.post("/", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const parseResult = createTrackSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const { eventId, name, description } = parseResult.data;

    // Verify permission to manage the event
    const canManage = await checkEventOwnership(eventId, req.user);
    if (!canManage) {
      return next(new AppError("You do not have permission to add tracks to this event.", 403));
    }

    const track = await Track.create({
      event: eventId,
      name,
      description
    });

    res.status(201).json({
      success: true,
      track
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/tracks/event/:eventId
// @desc    Get all tracks for an event (Public)
router.get("/event/:eventId", async (req, res, next) => {
  try {
    const tracks = await Track.find({ event: req.params.eventId }).sort({ createdAt: 1 });
    res.status(200).json({
      success: true,
      tracks
    });
  } catch (err) {
    next(err);
  }
});

// @route   PUT /api/tracks/:id
// @desc    Update a track (Admin or owning organizer)
router.put("/:id", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const parseResult = updateTrackSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const track = await Track.findById(req.params.id);
    if (!track) {
      return next(new AppError("Track not found.", 404));
    }

    // Verify permission to manage the parent event
    const canManage = await checkEventOwnership(track.event, req.user);
    if (!canManage) {
      return next(new AppError("You do not have permission to modify tracks on this event.", 403));
    }

    // Apply updates
    const { name, description } = parseResult.data;
    if (name) track.name = name;
    if (description !== undefined) track.description = description;

    await track.save();

    res.status(200).json({
      success: true,
      track
    });
  } catch (err) {
    next(err);
  }
});

// @route   DELETE /api/tracks/:id
// @desc    Delete a track (Admin or owning organizer)
router.delete("/:id", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const track = await Track.findById(req.params.id);
    if (!track) {
      return next(new AppError("Track not found.", 404));
    }

    // Verify permission to manage the parent event
    const canManage = await checkEventOwnership(track.event, req.user);
    if (!canManage) {
      return next(new AppError("You do not have permission to delete tracks on this event.", 403));
    }

    // Submissions read the track name from this document, so it must outlive them.
    if (await Submission.exists({ track: track._id })) {
      return next(new AppError("This track has submissions, so it cannot be deleted.", 409));
    }

    await Track.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: "Track deleted successfully."
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
