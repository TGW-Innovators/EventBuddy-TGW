const express = require('express');
const { protect, authorize } = require('../middlewares/auth');
const { Reservation, ResourceLock } = require('../models/Reservation');
const { SchedulingEngine, MongoReservationStore } = require('../utils/schedulingEngine');

const router = express.Router();

function createEngine() {
  return new SchedulingEngine({
    store: new MongoReservationStore({ Reservation, ResourceLock }),
  });
}

// POST /api/scheduling/reserve - Atomically reserve a venue/speaker/resource slot
router.post('/reserve', protect, authorize('organizer', 'admin'), async (req, res) => {
  try {
    const engine = createEngine();
    const candidate = {
      ...req.body,
      createdBy: req.user._id,
    };
    const result = await engine.reserveSlot(candidate);
    if (!result.success) {
      const status = result.conflicts ? 409 : 423;
      return res.status(status).json(result);
    }
    return res.status(201).json(result);
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// POST /api/scheduling/conflicts - Check conflicts and suggest alternatives
router.post('/conflicts', protect, async (req, res) => {
  try {
    const engine = createEngine();
    const existing = await Reservation.find({ status: 'confirmed' }).lean();
    const conflicts = engine.detectConflicts(existing, req.body);
    const alternatives =
      conflicts.length > 0 ? engine.suggestAlternatives(existing, req.body) : [];
    return res.status(200).json({
      success: true,
      hasConflicts: conflicts.length > 0,
      conflicts,
      alternatives,
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// GET /api/scheduling/bookings - List confirmed reservations
router.get('/bookings', protect, async (req, res) => {
  try {
    const bookings = await Reservation.find({ status: 'confirmed' })
      .sort({ startTime: 1 })
      .lean();
    return res.status(200).json({ success: true, bookings });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
