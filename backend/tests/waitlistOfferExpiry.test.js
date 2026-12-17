const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const {
  promoteWaitlistedInSession,
  confirmPromotedRegistration,
  expireStalePromotionsInSession,
} = require("../utils/waitlistService");

const originals = {
  eventFindById: Event.findById,
  eventFindOneAndUpdate: Event.findOneAndUpdate,
  eventUpdateOne: Event.updateOne,
  regFind: Registration.find,
  regFindOneAndUpdate: Registration.findOneAndUpdate,
};

let eventDoc;
let regDocs;

function chainQuery(result) {
  return {
    sort() {
      return this;
    },
    select() {
      return this;
    },
    session() {
      return this;
    },
    lean() {
      return Promise.resolve(result);
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(result).then(onFulfilled, onRejected);
    },
  };
}

describe("Waitlist time-boxed promotion offers and expiry reclamation", () => {
  before(() => {
    Event.findById = () => chainQuery(eventDoc);
    Event.updateOne = async (_filter, update) => {
      if (update.$inc?.registrationRevision) {
        eventDoc.registrationRevision =
          (eventDoc.registrationRevision || 0) + update.$inc.registrationRevision;
      }
      if (update.$inc?.registeredParticipantCount) {
        eventDoc.registeredParticipantCount +=
          update.$inc.registeredParticipantCount;
      }
      return { matchedCount: 1 };
    };
    Event.findOneAndUpdate = async (filter, update) => {
      if (
        filter.registeredParticipantCount !== undefined &&
        eventDoc.registeredParticipantCount !== filter.registeredParticipantCount
      ) {
        return null;
      }
      if (
        Array.isArray(filter.$or) &&
        eventDoc.maxParticipants > 0 &&
        eventDoc.registeredParticipantCount + 1 > eventDoc.maxParticipants
      ) {
        return null;
      }
      if (update.$set?.registeredParticipantCount !== undefined) {
        eventDoc.registeredParticipantCount = update.$set.registeredParticipantCount;
      }
      if (update.$inc?.registeredParticipantCount) {
        eventDoc.registeredParticipantCount +=
          update.$inc.registeredParticipantCount;
      }
      return eventDoc;
    };

    Registration.find = (filter) => {
      const matched = regDocs.filter((r) => {
        if (filter.status && r.status !== filter.status) return false;
        if (
          filter["promotionOffer.confirmedAt"] === null &&
          r.promotionOffer?.confirmedAt != null
        ) {
          return false;
        }
        if (
          filter["promotionOffer.expiredAt"] === null &&
          r.promotionOffer?.expiredAt != null
        ) {
          return false;
        }
        if (filter["promotionOffer.expiresAt"]?.$lte) {
          const exp = r.promotionOffer?.expiresAt;
          if (!exp || new Date(exp) > new Date(filter["promotionOffer.expiresAt"].$lte)) {
            return false;
          }
        }
        return true;
      });
      return chainQuery(matched);
    };

    Registration.findOneAndUpdate = async (filter, update) => {
      const target = regDocs.find((r) => {
        if (filter._id && String(r._id) !== String(filter._id)) return false;
        if (filter.status && r.status !== filter.status) return false;
        if (
          filter["promotionOffer.token"] &&
          r.promotionOffer?.token !== filter["promotionOffer.token"]
        ) {
          return false;
        }
        if (
          filter["promotionOffer.confirmedAt"] === null &&
          r.promotionOffer?.confirmedAt != null
        ) {
          return false;
        }
        if (
          filter["promotionOffer.expiredAt"] === null &&
          r.promotionOffer?.expiredAt != null
        ) {
          return false;
        }
        if (filter["promotionOffer.expiresAt"]?.$gt) {
          const exp = r.promotionOffer?.expiresAt;
          if (!exp || new Date(exp) <= new Date(filter["promotionOffer.expiresAt"].$gt)) {
            return false;
          }
        }
        return true;
      });
      if (!target) return null;
      for (const [k, v] of Object.entries(update.$set || {})) {
        if (k.startsWith("promotionOffer.")) {
          const sub = k.split(".")[1];
          target.promotionOffer = target.promotionOffer || {};
          target.promotionOffer[sub] = v;
        } else {
          target[k] = v;
        }
      }
      return target;
    };
  });

  after(() => {
    Event.findById = originals.eventFindById;
    Event.findOneAndUpdate = originals.eventFindOneAndUpdate;
    Event.updateOne = originals.eventUpdateOne;
    Registration.find = originals.regFind;
    Registration.findOneAndUpdate = originals.regFindOneAndUpdate;
  });

  test("issues time-boxed promotion offer and enforces valid confirmation token", async () => {
    const baseNow = new Date("2026-12-17T00:00:00.000Z");
    eventDoc = {
      _id: "evt-1",
      maxParticipants: 2,
      registeredParticipantCount: 1,
      registrationRevision: 0,
    };
    regDocs = [
      {
        _id: "reg-wait-1",
        event: "evt-1",
        status: "waitlisted",
        registrationType: "solo",
      },
    ];

    const promoted = await promoteWaitlistedInSession("evt-1", null, {
      requireConfirmation: true,
      offerTtlMs: 60_000,
      now: baseNow,
    });

    assert.equal(promoted.length, 1);
    assert.ok(promoted[0].promotionOffer.token);
    assert.equal(promoted[0].promotionOffer.confirmedAt, null);

    const wrongToken = await confirmPromotedRegistration(
      "reg-wait-1",
      "wrong-token",
      new Date("2026-12-17T00:00:30.000Z")
    );
    assert.equal(wrongToken, null);

    const confirmed = await confirmPromotedRegistration(
      "reg-wait-1",
      promoted[0].promotionOffer.token,
      new Date("2026-12-17T00:00:30.000Z")
    );
    assert.ok(confirmed);
    assert.ok(confirmed.promotionOffer.confirmedAt instanceof Date);
  });

  test("reclaims expired promotion offer and promotes next FIFO candidate", async () => {
    const now = new Date("2026-12-17T02:00:00.000Z");
    eventDoc = {
      _id: "evt-2",
      maxParticipants: 1,
      registeredParticipantCount: 1,
      registrationRevision: 0,
    };
    regDocs = [
      {
        _id: "reg-expired-offer",
        event: "evt-2",
        status: "registered",
        registrationType: "solo",
        promotionOffer: {
          token: "tok-expired",
          promotedAt: new Date("2026-12-17T00:00:00.000Z"),
          expiresAt: new Date("2026-12-17T01:00:00.000Z"),
          confirmedAt: null,
          expiredAt: null,
        },
      },
      {
        _id: "reg-next-fifo",
        event: "evt-2",
        status: "waitlisted",
        registrationType: "solo",
      },
    ];

    const outcome = await expireStalePromotionsInSession("evt-2", null, {
      now,
      requireConfirmation: true,
      offerTtlMs: 3600_000,
    });

    assert.deepEqual(outcome.expiredIds, ["reg-expired-offer"]);
    assert.equal(outcome.promoted.length, 1);
    assert.equal(outcome.promoted[0]._id, "reg-next-fifo");
    assert.equal(regDocs[0].status, "cancelled");
    assert.equal(regDocs[1].status, "registered");
    assert.equal(eventDoc.registeredParticipantCount, 1);
  });
});
