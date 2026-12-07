const EventEmitter = require('events');

/**
 * Creates default domain-specific planning agents (Budget, Logistics, Marketing)
 * that validate event proposals against organizer constraints.
 */
function createDefaultEventAgents({ maxBudget = 10000, maxAttendees = 500 } = {}) {
  return [
    {
      id: 'budget-agent',
      role: 'budget',
      evaluate: async (proposal) => {
        const budget = Number(proposal.budget ?? 0);
        if (budget > maxBudget) {
          return {
            approved: false,
            critique: `Proposed budget (${budget}) exceeds maxBudget (${maxBudget})`,
            counterProposal: { budget: maxBudget },
          };
        }
        return { approved: true, critique: 'Budget within approved limit' };
      },
    },
    {
      id: 'logistics-agent',
      role: 'logistics',
      evaluate: async (proposal) => {
        const attendees = Number(proposal.attendees ?? 0);
        if (attendees > maxAttendees) {
          return {
            approved: false,
            critique: `Expected attendees (${attendees}) exceeds venue capacity (${maxAttendees})`,
            counterProposal: { attendees: maxAttendees },
          };
        }
        return { approved: true, critique: 'Venue capacity and logistics verified' };
      },
    },
    {
      id: 'marketing-agent',
      role: 'marketing',
      evaluate: async (proposal) => {
        if (!proposal.title || String(proposal.title).trim().length < 3) {
          return { approved: false, critique: 'Event title must be at least 3 characters' };
        }
        return { approved: true, critique: 'Event positioning approved' };
      },
    },
  ];
}

/**
 * Real-Time Multi-Agent Event Collaboration & Negotiation Pipeline.
 * Supports persisted session state and Socket.IO room streaming.
 */
class AgentNegotiationPipeline extends EventEmitter {
  constructor({ io = null, room = null, sessionStore = null } = {}) {
    super();
    this.agents = new Map();
    this.io = io;
    this.room = room;
    this.sessionStore = sessionStore;
  }

  _broadcast(eventName, payload) {
    this.emit(eventName, payload);
    if (this.io && this.room) {
      this.io.to(this.room).emit(`negotiation:${eventName}`, payload);
    }
  }

  registerAgent(agent) {
    if (!agent || !agent.id || typeof agent.evaluate !== 'function') {
      throw new Error('Agent must have an id and an evaluate function');
    }
    this.agents.set(agent.id, agent);
  }

  async _evaluateWithTimeout(agent, proposal, context, timeoutMs) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Agent ${agent.id} timed out after ${timeoutMs}ms`)),
        timeoutMs
      );
    });

    try {
      return await Promise.race([
        Promise.resolve(agent.evaluate(proposal, context)),
        timeoutPromise,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async runNegotiation(
    initialProposal,
    { maxRounds = 5, consensusThreshold = 1.0, roundTimeoutMs = 2000, sessionId = null } = {}
  ) {
    if (this.agents.size === 0) {
      throw new Error('At least one agent must be registered before running negotiation');
    }

    let currentProposal = { ...initialProposal };
    const history = [];

    for (let round = 1; round <= maxRounds; round++) {
      this._broadcast('round:start', { sessionId, round, proposal: currentProposal });

      const feedbacks = [];
      let approvedCount = 0;

      for (const agent of this.agents.values()) {
        let feedback;
        try {
          feedback = await this._evaluateWithTimeout(
            agent,
            currentProposal,
            { round, history },
            roundTimeoutMs
          );
        } catch (err) {
          feedback = { approved: false, timedOut: true, critique: err.message };
        }

        if (feedback.approved) {
          approvedCount += 1;
        }

        const entry = { agentId: agent.id, role: agent.role, ...feedback };
        feedbacks.push(entry);
        this._broadcast('agent:feedback', { sessionId, round, feedback: entry });

        if (!feedback.approved && feedback.counterProposal && typeof feedback.counterProposal === 'object') {
          currentProposal = { ...currentProposal, ...feedback.counterProposal };
        }
      }

      const approvalRatio = approvedCount / this.agents.size;
      history.push({ round, approvalRatio, feedbacks, proposal: { ...currentProposal } });

      if (this.sessionStore && sessionId) {
        await this.sessionStore.update(sessionId, {
          rounds: round,
          proposal: currentProposal,
          history,
        });
      }

      this._broadcast('round:complete', { sessionId, round, approvalRatio, proposal: currentProposal });

      if (approvalRatio >= consensusThreshold) {
        const result = { sessionId, status: 'converged', rounds: round, proposal: currentProposal, history };
        if (this.sessionStore && sessionId) {
          await this.sessionStore.update(sessionId, { status: 'converged', rounds: round, proposal: currentProposal, history });
        }
        this._broadcast('negotiation:converged', result);
        return result;
      }
    }

    const escalated = {
      sessionId,
      status: 'escalated',
      reason: 'Max negotiation rounds reached without consensus',
      rounds: maxRounds,
      proposal: currentProposal,
      history,
    };
    if (this.sessionStore && sessionId) {
      await this.sessionStore.update(sessionId, {
        status: 'escalated',
        reason: escalated.reason,
        rounds: maxRounds,
        proposal: currentProposal,
        history,
      });
    }
    this._broadcast('negotiation:escalated', escalated);
    return escalated;
  }
}

module.exports = { AgentNegotiationPipeline, createDefaultEventAgents };
