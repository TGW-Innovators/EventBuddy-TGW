const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { AgentNegotiationPipeline } = require('../utils/agentNegotiationPipeline');

describe('AgentNegotiationPipeline', () => {
  it('converges when agents refine a proposal and reach consensus', async () => {
    const pipeline = new AgentNegotiationPipeline();
    const events = [];
    pipeline.on('round:start', (e) => events.push(`start:${e.round}`));
    pipeline.on('negotiation:converged', (e) => events.push(`converged:${e.rounds}`));

    pipeline.registerAgent({
      id: 'budget-agent',
      role: 'budget',
      evaluate: async (proposal) => {
        if (proposal.budget > 5000) {
          return { approved: false, critique: 'Over budget', counterProposal: { budget: 5000 } };
        }
        return { approved: true, critique: 'Within budget' };
      },
    });

    pipeline.registerAgent({
      id: 'logistics-agent',
      role: 'logistics',
      evaluate: async () => ({ approved: true, critique: 'Venue available' }),
    });

    const result = await pipeline.runNegotiation({ title: 'AI Summit', budget: 8000 }, { maxRounds: 3 });
    assert.equal(result.status, 'converged');
    assert.equal(result.rounds, 2);
    assert.equal(result.proposal.budget, 5000);
    assert.deepEqual(events, ['start:1', 'start:2', 'converged:2']);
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
