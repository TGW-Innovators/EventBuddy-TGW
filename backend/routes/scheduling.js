const router = require("express").Router();
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Reservation = require("../models/ScheduleReservation");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { bookingSchema } = require("../utils/schedulingEngine");
const { reserve, alternatives } = require("../utils/schedulingService");
router.use(protect, authorize("organizer", "admin"));
router.param("eventId", async (req, res, next, id) => {
  try {
    if (!mongoose.isObjectIdOrHexString(id)) return next(new AppError("Invalid event ID", 400));
    const event = await Event.findById(id);
    if (!event) return next(new AppError("Event not found", 404));
    if (req.user.role !== "admin" && String(event.organizer) !== String(req.user._id)) return next(new AppError("Forbidden", 403));
    req.schedulingEvent = event;
    next();
  } catch (err) { next(err); }
});
router.post("/event/:eventId", async (req, res, next) => {
  try {
    const parsed = bookingSchema.safeParse(req.body);
    if (!parsed.success) return next(new AppError("Invalid booking: " + parsed.error.issues.map(i => i.message).join("; "), 400));
    const event = req.schedulingEvent;
    const candidate = parsed.data;
    if (["cancelled", "completed"].includes(event.status) || candidate.start < event.eventStart || candidate.end > event.eventEnd) return next(new AppError("Booking outside active event window", 400));
    const reservation = await reserve(event, candidate);
    if (!reservation) return res.status(409).json({ success: false, message: "Resource unavailable", alternatives: await alternatives(event, candidate) });
    res.status(201).json({ success: true, reservation });
  } catch (err) { next(err); }
});
router.get("/event/:eventId", async (req, res, next) => {
  try {
    const reservations = await Reservation.find({ event: req.schedulingEvent._id }).sort({ start: 1, _id: 1 }).limit(500);
    res.json({ success: true, reservations });
  } catch (err) { next(err); }
});
router.delete("/event/:eventId/:id", async (req, res, next) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) return next(new AppError("Invalid reservation ID", 400));
    const removed = await Reservation.findOneAndDelete({ _id: req.params.id, event: req.schedulingEvent._id });
    if (!removed) return next(new AppError("Reservation not found", 404));
    res.json({ success: true });
  } catch (err) { next(err); }
});
module.exports = router;
