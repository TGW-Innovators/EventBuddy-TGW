const mongoose = require('mongoose');

const reservationSchema = new mongoose.Schema(
  {
    eventId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Event',
      required: false,
    },
    venueId: {
      type: String,
      trim: true,
      index: true,
    },
    speakerId: {
      type: String,
      trim: true,
      index: true,
    },
    resourceIds: {
      type: [String],
      default: [],
      index: true,
    },
    startTime: {
      type: Number,
      required: true,
    },
    endTime: {
      type: Number,
      required: true,
    },
    status: {
      type: String,
      enum: ['confirmed', 'cancelled'],
      default: 'confirmed',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  { timestamps: true }
);

reservationSchema.index({ venueId: 1, startTime: 1, endTime: 1 });
reservationSchema.index({ speakerId: 1, startTime: 1, endTime: 1 });

const resourceLockSchema = new mongoose.Schema({
  key: {
    type: String,
    required: true,
    unique: true,
  },
  token: {
    type: String,
    required: true,
  },
  expiresAt: {
    type: Date,
    required: true,
    index: { expireAfterSeconds: 0 },
  },
});

const Reservation =
  mongoose.models.Reservation || mongoose.model('Reservation', reservationSchema);
const ResourceLock =
  mongoose.models.ResourceLock || mongoose.model('ResourceLock', resourceLockSchema);

module.exports = {
  Reservation,
  ResourceLock,
};
