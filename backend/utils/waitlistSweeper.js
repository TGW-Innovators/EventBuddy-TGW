const Registration = require("../models/Registration");
const { expirePromotion } = require("./waitlistService");
const { deliverPendingWaitlistNotifications } = require("./waitlistNotificationOutbox");

async function sweepExpiredOffers(now = new Date()) {
  const offers = await Registration.find({
    status: "offered", promotionExpiresAt: { $lte: now },
  }).sort({ promotionExpiresAt: 1, _id: 1 }).limit(100).select("event").lean();
  for (const offer of offers) {
    try {
      await expirePromotion(offer.event, offer._id, now);
    } catch (error) {
      console.error("Waitlist expiry processing failed:", error.message);
    }
  }
  // Also retries notifications committed by promotion/cancellation flows on
  // earlier ticks or by a previous process that exited before delivery.
  await deliverPendingWaitlistNotifications(now, 100);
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
