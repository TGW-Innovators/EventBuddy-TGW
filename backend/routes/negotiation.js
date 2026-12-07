const express = require('express');
const { protect, authorize } = require('../middlewares/auth');
const { NegotiationSession } = require('../models/NegotiationSession');
const {
  AgentNegotiationPipeline,
  createDefaultEventAgents,
} = require('../utils/agentNegotiationPipeline');

const router = express.Router();

const mongoSessionStore = {
  async update(sessionId, patch) {
    return NegotiationSession.findByIdAndUpdate(sessionId, { $set: patch }, { new: true });
  },
};

// POST /api/negotiation/start - Start a persisted multi-agent negotiation session
router.post('/start', protect, authorize('organizer', 'admin'), async (req, res) => {
  try {
    const { eventId, proposal = {}, constraints = {}, maxRounds = 5 } = req.body;
    const session = await NegotiationSession.create({
      eventId: eventId || undefined,
      createdBy: req.user._id,
      status: 'running',
      constraints,
      proposal,
    });

    const io = req.app.get('io');
    const room = eventId ? `event:${eventId}` : `negotiation:${session._id}`;
    const pipeline = new AgentNegotiationPipeline({
      io,
      room,
      sessionStore: mongoSessionStore,
    });

    for (const agent of createDefaultEventAgents(constraints)) {
      pipeline.registerAgent(agent);
    }

    const result = await pipeline.runNegotiation(proposal, {
      maxRounds,
      sessionId: String(session._id),
    });

    return res.status(200).json({ success: true, sessionId: session._id, ...result });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// GET /api/negotiation/:sessionId - Fetch persisted negotiation state
router.get('/:sessionId', protect, async (req, res) => {
  try {
    const session = await NegotiationSession.findById(req.params.sessionId).lean();
    if (!session) {
      return res.status(404).json({ success: false, error: 'Negotiation session not found' });
    }
    return res.status(200).json({ success: true, session });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// GET /api/negotiation/:sessionId/stream - SSE endpoint for live negotiation state
router.get('/:sessionId/stream', protect, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  try {
    const session = await NegotiationSession.findById(req.params.sessionId).lean();
    if (!session) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: 'Session not found' })}\n\n`);
      return res.end();
    }
    res.write(`event: snapshot\ndata: ${JSON.stringify(session)}\n\n`);
    return res.end();
  } catch (err) {
    res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
    return res.end();
  }
});

module.exports = router;
