const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  SchedulingEngine,
  InMemoryReservationStore,
  intervalsOverlap,
} = require('../utils/schedulingEngine');

describe('SchedulingEngine', () => {
  it('detects venue, speaker, and resource conflicts', () => {
    const engine = new SchedulingEngine();
    const existing = [
      { id: 'b1', venueId: 'hall-a', speakerId: 'spk-1', resourceIds: ['mic-1'], startTime: 1000, endTime: 2000 },
    ];

    const conflicts = engine.detectConflicts(existing, {
      venueId: 'hall-a',
      speakerId: 'spk-1',
      resourceIds: ['mic-1'],
      startTime: 1500,
      endTime: 2500,
    });

    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0].reasons, ['venue:hall-a', 'speaker:spk-1', 'resource:mic-1']);
  });

  it('allows adjacent non-overlapping bookings', async () => {
    assert.equal(intervalsOverlap(1000, 2000, 2000, 3000), false);
    const engine = new SchedulingEngine();
    const r1 = await engine.reserveSlot({ id: 'b1', venueId: 'hall-a', startTime: 1000, endTime: 2000 });
    const r2 = await engine.reserveSlot({ id: 'b2', venueId: 'hall-a', startTime: 2000, endTime: 3000 });
    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
  });

  it('prevents double-booking across two engine instances sharing a distributed store', async () => {
    const sharedStore = new InMemoryReservationStore();
    // Simulate async DB latency in listConfirmedBookings to expose real race windows
    const origList = sharedStore.listConfirmedBookings.bind(sharedStore);
    sharedStore.listConfirmedBookings = async () => {
      await new Promise((r) => setTimeout(r, 15));
      return origList();
    };

    const instanceA = new SchedulingEngine({ store: sharedStore });
    const instanceB = new SchedulingEngine({ store: sharedStore });

    const attempts = await Promise.all([
      instanceA.reserveSlot({ venueId: 'hall-a', speakerId: 'spk-1', startTime: 1000, endTime: 2000 }),
      instanceB.reserveSlot({ venueId: 'hall-a', speakerId: 'spk-2', startTime: 1200, endTime: 1800 }),
    ]);

    const successes = attempts.filter((r) => r.success);
    const failures = attempts.filter((r) => !r.success);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
  });

  it('suggests conflict-free alternative slots', () => {
    const engine = new SchedulingEngine();
    const existing = [
      { id: 'b1', venueId: 'hall-a', startTime: 1000, endTime: 2000 },
    ];
    const alternatives = engine.suggestAlternatives(
      existing,
      { venueId: 'hall-a', startTime: 1000, endTime: 1500 },
      { stepMs: 500, maxSuggestions: 2 }
    );

    assert.equal(alternatives.length, 2);
    assert.deepEqual(alternatives[0], { startTime: 2000, endTime: 2500 });
    assert.deepEqual(alternatives[1], { startTime: 2500, endTime: 3000 });
  });
});
