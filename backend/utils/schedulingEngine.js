const crypto = require('crypto');

/**
 * Checks whether two time intervals [startA, endA) and [startB, endB) overlap.
 * @param {number} startA
 * @param {number} endA
 * @param {number} startB
 * @param {number} endB
 * @returns {boolean}
 */
function intervalsOverlap(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

/**
 * Distributed Event Scheduling & Conflict Resolution Engine.
 * Supports constraint-based conflict detection across venues, speakers, and resources,
 * atomic reservation locks to prevent concurrent double-bookings, and automated
 * fallback slot suggestions.
 */
class SchedulingEngine {
  constructor({ defaultLockTtlMs = 5000 } = {}) {
    this.defaultLockTtlMs = defaultLockTtlMs;
    this.locks = new Map();
    this.bookings = [];
  }

  /**
   * Validates a candidate booking's time range.
   * @param {object} candidate
   */
  _validateCandidate(candidate) {
    if (!candidate || typeof candidate.startTime !== 'number' || typeof candidate.endTime !== 'number') {
      throw new Error('Candidate booking must include numeric startTime and endTime');
    }
    if (candidate.startTime >= candidate.endTime) {
      throw new Error('startTime must be strictly less than endTime');
    }
  }

  /**
   * Detects conflicts between a candidate booking and existing bookings.
   * @param {Array<object>} bookings
   * @param {object} candidate
   * @returns {Array<{booking: object, reasons: string[]}>}
   */
  detectConflicts(bookings, candidate) {
    this._validateCandidate(candidate);
    const conflicts = [];
    const candidateResources = new Set(candidate.resourceIds || []);

    for (const existing of bookings) {
      if (candidate.id && existing.id === candidate.id) continue;
      if (!intervalsOverlap(existing.startTime, existing.endTime, candidate.startTime, candidate.endTime)) {
        continue;
      }

      const reasons = [];
      if (candidate.venueId && existing.venueId === candidate.venueId) {
        reasons.push(`venue:${candidate.venueId}`);
      }
      if (candidate.speakerId && existing.speakerId === candidate.speakerId) {
        reasons.push(`speaker:${candidate.speakerId}`);
      }
      if (existing.resourceIds && existing.resourceIds.length > 0) {
        for (const resId of existing.resourceIds) {
          if (candidateResources.has(resId)) {
            reasons.push(`resource:${resId}`);
          }
        }
      }

      if (reasons.length > 0) {
        conflicts.push({ booking: existing, reasons });
      }
    }

    return conflicts;
  }

  /**
   * Acquires an atomic lock for a resource key.
   * @param {string} key
   * @param {number} [ttlMs]
   * @returns {string|null} Lock token if acquired, null if already locked.
   */
  acquireLock(key, ttlMs = this.defaultLockTtlMs) {
    const now = Date.now();
    const existing = this.locks.get(key);
    if (existing && existing.expiresAt > now) {
      return null;
    }
    const token = crypto.randomUUID();
    this.locks.set(key, { token, expiresAt: now + ttlMs });
    return token;
  }

  /**
   * Releases a lock only if the caller holds the matching token.
   * @param {string} key
   * @param {string} token
   * @returns {boolean}
   */
  releaseLock(key, token) {
    const existing = this.locks.get(key);
    if (!existing || existing.token !== token) {
      return false;
    }
    this.locks.delete(key);
    return true;
  }

  /**
   * Builds deterministic sorted lock keys for a candidate booking to prevent deadlocks.
   * @param {object} candidate
   * @returns {string[]}
   */
  _buildLockKeys(candidate) {
    const keys = [];
    if (candidate.venueId) keys.push(`venue:${candidate.venueId}`);
    if (candidate.speakerId) keys.push(`speaker:${candidate.speakerId}`);
    for (const resId of candidate.resourceIds || []) {
      keys.push(`resource:${resId}`);
    }
    return keys.sort();
  }

  /**
   * Atomically reserves a slot if no conflicts exist and all resource locks are acquired.
   * @param {object} candidate
   * @returns {{success: boolean, booking?: object, conflicts?: Array, error?: string}}
   */
  reserveSlot(candidate) {
    this._validateCandidate(candidate);
    const lockKeys = this._buildLockKeys(candidate);
    const acquired = [];

    try {
      for (const key of lockKeys) {
        const token = this.acquireLock(key);
        if (!token) {
          return { success: false, error: `Resource lock contention on ${key}` };
        }
        acquired.push({ key, token });
      }

      const conflicts = this.detectConflicts(this.bookings, candidate);
      if (conflicts.length > 0) {
        return { success: false, conflicts, error: 'Scheduling conflict detected' };
      }

      const booking = {
        id: candidate.id || crypto.randomUUID(),
        ...candidate,
      };
      this.bookings.push(booking);
      return { success: true, booking };
    } finally {
      for (const { key, token } of acquired) {
        this.releaseLock(key, token);
      }
    }
  }

  /**
   * Suggests alternative conflict-free time slots after the requested startTime.
   * @param {Array<object>} bookings
   * @param {object} candidate
   * @param {object} [options]
   * @returns {Array<{startTime: number, endTime: number}>}
   */
  suggestAlternatives(bookings, candidate, { stepMs = 30 * 60 * 1000, maxSuggestions = 3, maxIterations = 48 } = {}) {
    this._validateCandidate(candidate);
    const duration = candidate.endTime - candidate.startTime;
    const suggestions = [];
    let cursor = candidate.startTime + stepMs;

    for (let i = 0; i < maxIterations && suggestions.length < maxSuggestions; i++) {
      const probe = { ...candidate, startTime: cursor, endTime: cursor + duration };
      if (this.detectConflicts(bookings, probe).length === 0) {
        suggestions.push({ startTime: probe.startTime, endTime: probe.endTime });
      }
      cursor += stepMs;
    }

    return suggestions;
  }
}

module.exports = {
  SchedulingEngine,
  intervalsOverlap,
};
