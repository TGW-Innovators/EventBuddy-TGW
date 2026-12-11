const mongoose = require("mongoose");
const Event = require("../models/Event");
const Track = require("../models/Track");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const ScheduledEmail = require("../models/ScheduledEmail");
const Round = require("../models/Round");
const Announcement = require("../models/Announcement");
const Community = require("../models/Community");
const Message = require("../models/Message");
const Poll = require("../models/Poll");
const TeamRequest = require("../models/TeamRequest");
const EventAssetCleanup = require("../models/EventAssetCleanup");
const storageService = require("./storageService");

function uniqueUrls(urls) {
  return [...new Set(urls.filter((url) => typeof url === "string" && url.trim()))];
}

async function processEventAssetCleanup(cleanup, storage = storageService) {
  const now = new Date();
  const claimed = await EventAssetCleanup.findOneAndUpdate(
    {
      _id: cleanup._id,
      status: { $in: ["pending", "processing"] },
      $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }],
    },
    { $set: { status: "processing", leaseUntil: new Date(now.getTime() + 5 * 60 * 1000) } },
    { new: true }
  );
  if (!claimed) return false;

  try {
    for (const url of claimed.urls) {
      const deleted = await storage.delete(url);
      // false means the asset is already absent or is not managed by this provider.
      if (deleted === false && storage.strictDeleteResults) {
        throw new Error("Storage provider did not confirm deletion.");
      }
    }
    await EventAssetCleanup.updateOne(
      { _id: claimed._id },
      { $set: { status: "completed", leaseUntil: null, lastError: "" } }
    );
    return true;
  } catch (error) {
    const attempts = claimed.attempts + 1;
    const delayMs = Math.min(60 * 60 * 1000, 1000 * 2 ** Math.min(attempts, 10));
    await EventAssetCleanup.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: "pending",
          leaseUntil: null,
          nextRetryAt: new Date(Date.now() + delayMs),
          lastError: String(error.message || error).slice(0, 2000),
        },
        $inc: { attempts: 1 },
      }
    );
    throw error;
  }
}

async function deleteEvent(eventId) {
  const session = await mongoose.startSession();
  let cleanup;
  try {
    await session.withTransaction(async () => {
      const event = await Event.findById(eventId).session(session);
      if (!event) {
        const error = new Error("Event not found.");
        error.statusCode = 404;
        throw error;
      }

      // Keep operations sequential: the MongoDB Node driver does not support
      // parallel operations on a single transaction session.
      const submissions = await Submission.find({ event: eventId })
        .select("fileUrl")
        .session(session);
      const forms = await Form.find({ event: eventId }).select("_id").session(session);
      const communities = await Community.find({ event: eventId }).select("_id").session(session);
      const formIds = forms.map((form) => form._id);
      const communityIds = communities.map((community) => community._id);
      const messages = communityIds.length
        ? await Message.find({ community: { $in: communityIds } }).select("attachments.url").session(session)
        : [];

      const urls = uniqueUrls([
        event.bannerUrl,
        ...submissions.map((submission) => submission.fileUrl),
        ...messages.flatMap((message) => (message.attachments || []).map((file) => file.url)),
      ]);

      // Persist external cleanup before deleting the owning documents. MongoDB
      // commits this outbox record atomically with the database cascade.
      if (urls.length) {
        [cleanup] = await EventAssetCleanup.create(
          [{ eventId: event._id, urls, status: "pending", nextRetryAt: new Date() }],
          { session }
        );
      }

      if (communityIds.length) {
        await Message.deleteMany({ community: { $in: communityIds } }, { session });
        await Poll.deleteMany({ community: { $in: communityIds } }, { session });
      }

      await Track.deleteMany({ event: eventId }, { session });
      await Round.deleteMany({ event: eventId }, { session });
      await Registration.deleteMany({ event: eventId }, { session });
      await Submission.deleteMany({ event: eventId }, { session });
      await FormResponse.deleteMany({ form: { $in: formIds } }, { session });
      await Form.deleteMany({ event: eventId }, { session });
      await ScheduledEmail.deleteMany({ event: eventId }, { session });
      await Announcement.deleteMany({ event: eventId }, { session });
      await Community.deleteMany({ event: eventId }, { session });
      await TeamRequest.deleteMany({ event: eventId }, { session });
      await Event.deleteOne({ _id: eventId }, { session });
    });
  } finally {
    await session.endSession();
  }

  // Storage is outside the transaction. The durable outbox remains pending if
  // this immediate attempt fails and the scheduled worker will retry it.
  if (cleanup) {
    try {
      await processEventAssetCleanup(cleanup);
    } catch (error) {
      console.error("[Event Deletion] Asset cleanup deferred for retry:", error.message);
    }
  }
}

async function runPendingEventAssetCleanups(now = new Date()) {
  const pending = await EventAssetCleanup.find({
    status: { $in: ["pending", "processing"] },
    nextRetryAt: { $lte: now },
    $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }],
  }).select("_id");
  const results = [];
  for (const item of pending) {
    try {
      results.push(await processEventAssetCleanup(item));
    } catch (error) {
      results.push(false);
      console.error("[Event Deletion] Asset cleanup retry failed:", error.message);
    }
  }
  return results;
}

module.exports = { deleteEvent, processEventAssetCleanup, runPendingEventAssetCleanups };
