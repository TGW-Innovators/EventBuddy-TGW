const Registration = require("../models/Registration");
const { expirePromotion } = require("./waitlistService");
const { notifyOffer } = require("./waitlistNotifications");

async function sweepExpiredOffers(now = new Date()) {
  const offers = await Registration.find({
    status: "offered", promotionExpiresAt: { $lte: now },
  }).sort({ promotionExpiresAt: 1, _id: 1 }).limit(100).select("event").lean();
  for (const offer of offers) {
    try {
      const outcome = await expirePromotion(offer.event, offer._id, now);
      if (!outcome) continue;
      await notifyOffer(outcome.expired, true);
      for (const promoted of outcome.promoted) await notifyOffer(promoted);
    } catch (error) {
      console.error("Waitlist expiry processing failed:", error.message);
    }
  }
}

function startWaitlistSweeper() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await sweepExpiredOffers(); }
    catch (error) { console.error("Waitlist sweep failed:", error.message); }
    finally { running = false; }
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
module.exports = { sweepExpiredOffers, startWaitlistSweeper };
