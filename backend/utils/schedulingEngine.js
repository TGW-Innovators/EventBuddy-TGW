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
 * Shared in-memory store adapter (also used for multi-instance simulation in tests).
 */
class InMemoryReservationStore {
  constructor() {
    this.locks = new Map();
    this.bookings = [];
  }

  async acquireLock(key, token, ttlMs) {
    const now = Date.now();
    const existing = this.locks.get(key);
    if (existing && existing.expiresAt > now) {
      return false;
    }
    this.locks.set(key, { token, expiresAt: now + ttlMs });
    return true;
  }

  async releaseLock(key, token) {
    const existing = this.locks.get(key);
    if (!existing || existing.token !== token) {
      return false;
    }
    this.locks.delete(key);
    return true;
  }

  async listConfirmedBookings() {
    return this.bookings.filter((b) => b.status !== 'cancelled');
  }

  async createBooking(candidate) {
    const booking = {
      id: candidate.id || crypto.randomUUID(),
      status: 'confirmed',
      ...candidate,
    };
    this.bookings.push(booking);
    return booking;
  }
}

/**
 * MongoDB-backed distributed reservation & lock store for multi-instance deployments.
 */
class MongoReservationStore {
  constructor({ Reservation, ResourceLock }) {
    this.Reservation = Reservation;
    this.ResourceLock = ResourceLock;
  }

  async acquireLock(key, token, ttlMs) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    try {
      const doc = await this.ResourceLock.findOneAndUpdate(
        { key, expiresAt: { $lte: now } },
        { $set: { token, expiresAt } },
        { new: true }
      );
      if (doc) return true;

      await this.ResourceLock.create({ key, token, expiresAt });
      return true;
    } catch (err) {
      if (err && err.code === 11000) {
        return false;
      }
      throw err;
    }
  }

  async releaseLock(key, token) {
    const res = await this.ResourceLock.deleteOne({ key, token });
    return res.deletedCount > 0;
  }

  async listConfirmedBookings(candidate) {
    const query = {
      status: 'confirmed',
      startTime: { $lt: candidate.endTime },
      endTime: { $gt: candidate.startTime },
    };
    const or = [];
    if (candidate.venueId) or.push({ venueId: candidate.venueId });
    if (candidate.speakerId) or.push({ speakerId: candidate.speakerId });
    if (candidate.resourceIds && candidate.resourceIds.length > 0) {
      or.push({ resourceIds: { $in: candidate.resourceIds } });
    }
    if (or.length > 0) {
      query.$or = or;
    }
    return this.Reservation.find(query).lean();
  }

  async createBooking(candidate) {
    const doc = await this.Reservation.create({
      ...candidate,
      status: 'confirmed',
    });
    return doc.toObject ? doc.toObject() : doc;
  }
}

/**
 * Distributed Event Scheduling & Conflict Resolution Engine.
 */
class SchedulingEngine {
  constructor({ defaultLockTtlMs = 5000, store = new InMemoryReservationStore() } = {}) {
    this.defaultLockTtlMs = defaultLockTtlMs;
    this.store = store;
  }

  _validateCandidate(candidate) {
    if (!candidate || typeof candidate.startTime !== 'number' || typeof candidate.endTime !== 'number') {
      throw new Error('Candidate booking must include numeric startTime and endTime');
    }
    if (candidate.startTime >= candidate.endTime) {
      throw new Error('startTime must be strictly less than endTime');
    }
  }

  detectConflicts(bookings, candidate) {
    this._validateCandidate(candidate);
    const conflicts = [];
    const candidateResources = new Set(candidate.resourceIds || []);

    for (const existing of bookings) {
      const existingId = existing.id || (existing._id ? String(existing._id) : null);
      if (candidate.id && existingId === String(candidate.id)) continue;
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

  _buildLockKeys(candidate) {
    const keys = [];
    if (candidate.venueId) keys.push(`venue:${candidate.venueId}`);
    if (candidate.speakerId) keys.push(`speaker:${candidate.speakerId}`);
    for (const resId of candidate.resourceIds || []) {
      keys.push(`resource:${resId}`);
    }
    return [...new Set(keys)].sort();
  }

  async reserveSlot(candidate) {
    this._validateCandidate(candidate);
    const lockKeys = this._buildLockKeys(candidate);
    const acquired = [];

    try {
      for (const key of lockKeys) {
        const token = crypto.randomUUID();
        const ok = await this.store.acquireLock(key, token, this.defaultLockTtlMs);
        if (!ok) {
          return { success: false, error: `Resource lock contention on ${key}` };
        }
        acquired.push({ key, token });
      }

      const existingBookings = await this.store.listConfirmedBookings(candidate);
      const conflicts = this.detectConflicts(existingBookings, candidate);
      if (conflicts.length > 0) {
        return { success: false, conflicts, error: 'Scheduling conflict detected' };
      }

      const booking = await this.store.createBooking(candidate);
      return { success: true, booking };
    } finally {
      for (const { key, token } of acquired) {
        await this.store.releaseLock(key, token);
      }
    }
  }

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
  InMemoryReservationStore,
  MongoReservationStore,
  intervalsOverlap,
};
