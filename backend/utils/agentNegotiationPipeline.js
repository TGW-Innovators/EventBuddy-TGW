const EventEmitter = require('events');

/**
 * Real-Time Multi-Agent Event Collaboration & Negotiation Pipeline.
 * Coordinates multiple specialized agents (e.g., Budget, Logistics, Marketing)
 * through iterative proposal/critique rounds with live event streaming,
 * timeout protection, and organizer escalation on deadlock.
 */
class AgentNegotiationPipeline extends EventEmitter {
  constructor() {
    super();
    this.agents = new Map();
  }

  /**
   * Registers an agent into the negotiation pipeline.
   * @param {object} agent
   * @param {string} agent.id
   * @param {string} agent.role
   * @param {function(object, object): Promise<{approved: boolean, score?: number, critique?: string, counterProposal?: object}>} agent.evaluate
   */
  registerAgent(agent) {
    if (!agent || !agent.id || typeof agent.evaluate !== 'function') {
      throw new Error('Agent must have an id and an evaluate function');
    }
    this.agents.set(agent.id, agent);
  }

  /**
   * Evaluates a single agent with a bounded timeout.
   * @private
   */
  async _evaluateWithTimeout(agent, proposal, context, timeoutMs) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Agent ${agent.id} timed out after ${timeoutMs}ms`)), timeoutMs);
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

  /**
   * Runs a multi-round negotiation until consensus or maxRounds escalation.
   * @param {object} initialProposal
   * @param {object} [options]
   * @returns {Promise<{status: 'converged'|'escalated', rounds: number, proposal: object, history: Array}>}
   */
  async runNegotiation(
    initialProposal,
    { maxRounds = 5, consensusThreshold = 1.0, roundTimeoutMs = 2000 } = {}
  ) {
    if (this.agents.size === 0) {
      throw new Error('At least one agent must be registered before running negotiation');
    }

    let currentProposal = { ...initialProposal };
    const history = [];

    for (let round = 1; round <= maxRounds; round++) {
      this.emit('round:start', { round, proposal: currentProposal });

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
        this.emit('agent:feedback', { round, feedback: entry });

        if (!feedback.approved && feedback.counterProposal && typeof feedback.counterProposal === 'object') {
          currentProposal = { ...currentProposal, ...feedback.counterProposal };
        }
      }

      const approvalRatio = approvedCount / this.agents.size;
      history.push({ round, approvalRatio, feedbacks, proposal: { ...currentProposal } });
      this.emit('round:complete', { round, approvalRatio, proposal: currentProposal });

      if (approvalRatio >= consensusThreshold) {
        const result = { status: 'converged', rounds: round, proposal: currentProposal, history };
        this.emit('negotiation:converged', result);
        return result;
      }
    }

    const escalated = {
      status: 'escalated',
      reason: 'Max negotiation rounds reached without consensus',
      rounds: maxRounds,
      proposal: currentProposal,
      history,
    };
    this.emit('negotiation:escalated', escalated);
    return escalated;
  }
}

module.exports = { AgentNegotiationPipeline };
