const Notification = require("../models/Notification");

function safeText(value, fallback) {
  const text = String(value || "").trim();
  return (text || fallback).slice(0, 300);
}

async function createNotification({
  recipient,
  type,
  text,
  resource,
  dedupeKey,
}) {
  if (!recipient || !type || !resource?.kind || !resource?.id) {
    throw new Error("Notification requires recipient, type, and resource.");
  }

  const payload = {
    recipient,
    type,
    text: safeText(text, "You have a new notification."),
    resource,
    dedupeKey: dedupeKey || undefined,
  };

  let notification;
  try {
    notification = await Notification.create(payload);
  } catch (error) {
    if (error?.code === 11000 && dedupeKey) {
      notification = await Notification.findOne({
        recipient,
        dedupeKey,
      }).lean();
    } else if (
      error?.name === "ValidationError" &&
      Object.values(error.errors || {}).some(
        (fieldError) =>
          fieldError?.name === "CastError" &&
          ["ObjectId", "ObjectId"].includes(fieldError?.kind)
      )
    ) {
      console.error(
        "Notification persistence skipped because a workflow provided an invalid ObjectId:",
        error.message
      );
      return null;
    } else {
      throw error;
    }
  }

  if (notification) {
    try {
      const { getIO } = require("../socket");
      getIO()?.to(`user_${String(recipient)}`).emit(
        "notification_created",
        {
          id: String(notification._id),
          type: notification.type,
          text: notification.text,
          resource: notification.resource,
          createdAt: notification.createdAt,
          readAt: notification.readAt,
        }
      );
    } catch (error) {
      console.error("Notification socket delivery failed:", error.message);
    }
  }

  return notification;
}

module.exports = {
  createNotification,
};
