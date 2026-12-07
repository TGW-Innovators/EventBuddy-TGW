const mongoose = require('mongoose');

const negotiationSessionSchema = new mongoose.Schema(
  {
    eventId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Event',
      required: false,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false,
    },
    status: {
      type: String,
      enum: ['running', 'converged', 'escalated'],
      default: 'running',
    },
    constraints: {
      maxBudget: { type: Number, default: 10000 },
      maxAttendees: { type: Number, default: 500 },
    },
    proposal: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    rounds: {
      type: Number,
      default: 0,
    },
    reason: {
      type: String,
      default: null,
    },
    history: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
  },
  { timestamps: true }
);

const NegotiationSession =
  mongoose.models.NegotiationSession ||
  mongoose.model('NegotiationSession', negotiationSessionSchema);

module.exports = { NegotiationSession };
