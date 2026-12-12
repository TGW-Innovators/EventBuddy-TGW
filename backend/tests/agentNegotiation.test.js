const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  AgentNegotiationPipeline,
  createDefaultEventAgents,
} = require('../utils/agentNegotiationPipeline');

describe('AgentNegotiationPipeline', () => {
  it('converges with default budget/logistics/marketing agents, persists state, and broadcasts to Socket.IO room', async () => {
    const emitted = [];
    const mockIo = {
      to(room) {
        return {
          emit(event, payload) {
            emitted.push({ room, event, payload });
          },
        };
      },
    };
    const persistedUpdates = [];
    const mockStore = {
      async update(id, patch) {
        persistedUpdates.push({ id, ...patch });
      },
    };

    const pipeline = new AgentNegotiationPipeline({
      io: mockIo,
      room: 'event:123',
      sessionStore: mockStore,
    });
    for (const agent of createDefaultEventAgents({ maxBudget: 5000, maxAttendees: 300 })) {
      pipeline.registerAgent(agent);
    }

    const result = await pipeline.runNegotiation(
      { title: 'AI Summit', budget: 8000, attendees: 250 },
      { maxRounds: 3, sessionId: 'sess-1' }
    );

    assert.equal(result.status, 'converged');
    assert.equal(result.rounds, 2);
    assert.equal(result.proposal.budget, 5000);
    assert.ok(persistedUpdates.length >= 2);
    assert.equal(persistedUpdates[persistedUpdates.length - 1].status, 'converged');
    assert.ok(emitted.some((e) => e.room === 'event:123' && e.event === 'negotiation:negotiation:converged'));
  });

  it('escalates when maxRounds is reached without consensus', async () => {
    const pipeline = new AgentNegotiationPipeline();
    pipeline.registerAgent({
      id: 'strict-agent',
      role: 'compliance',
      evaluate: async () => ({ approved: false, critique: 'Policy mismatch' }),
    });

    const result = await pipeline.runNegotiation({ title: 'Hackathon' }, { maxRounds: 2 });
    assert.equal(result.status, 'escalated');
    assert.equal(result.rounds, 2);
  });

  it('handles agent timeouts gracefully without crashing the pipeline', async () => {
    const pipeline = new AgentNegotiationPipeline();
    pipeline.registerAgent({
      id: 'slow-agent',
      role: 'external',
      evaluate: () => new Promise((resolve) => setTimeout(() => resolve({ approved: true }), 200)),
    });

    const result = await pipeline.runNegotiation({ title: 'Demo Day' }, { maxRounds: 1, roundTimeoutMs: 20 });
    assert.equal(result.status, 'escalated');
    assert.equal(result.history[0].feedbacks[0].timedOut, true);
  });
});
