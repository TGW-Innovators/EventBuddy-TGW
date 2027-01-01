const User = require("../models/User");
const Event = require("../models/Event");
const emailService = require("./emailService");
const { createNotification } = require("./notificationService");

async function notifyOffer(registration, expired = false) {
  const event = await Event.findById(registration.event).select("title");
  const user = await User.findById(registration.participant).select("name email");
  const title = event?.title || "the event";
  try {
    const io = require("../socket").getIO();
    io?.to("user_" + String(registration.participant)).emit(
      expired ? "waitlist_offer_expired" : "waitlist_offer_created",
      { eventId: String(registration.event), registrationId: String(registration._id),
        expiresAt: registration.promotionExpiresAt }
    );
  } catch (error) {
    // Socket delivery is an optimization; email is the durable participant channel.
    console.error("Waitlist socket notification failed:", error.message);
  }
  await createNotification({
    recipient: registration.participant,
    type: expired ? "waitlist_expired" : "waitlist_promotion",
    text: expired
      ? `Your waitlist offer for ${title} expired.`
      : `A seat is reserved for you at ${title}. Confirm your promotion.`,
    resource: { kind: "registration", id: registration._id },
    dedupeKey: `waitlist:${registration._id}:${expired ? "expired" : "promotion"}:${registration.updatedAt || Date.now()}`,
  });
  if (!user?.email) return;
  try {
    if (expired) {
      await emailService.sendMailHelper({
        to: user.email, subject: "Waitlist offer expired",
        text: "Your offer for " + title + " expired. The reserved seat has been released.",
      });
    } else {
      await emailService.sendWaitlistPromotionEmail(user.email, user.name, title, registration.teamName || "");
    }
  } catch (error) {
    // Let the outbox worker schedule a durable retry instead of swallowing failures.
    throw error;
  }
}
module.exports = { notifyOffer };
