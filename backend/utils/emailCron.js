const cron = require("node-cron");
const ScheduledEmail = require("../models/ScheduledEmail");
const {
  dispatchScheduledEmail,
  resolveRecipients,
} = require("./scheduledEmailDispatcher");

async function runDueScheduledEmails(now = new Date(), { model = ScheduledEmail, dispatch = dispatchScheduledEmail } = {}) {
  const dueEmails = await model.find({
    $or: [
      {
        status: "scheduled",
        scheduledAt: { $lte: now },
      },
      { status: "failed", nextAttemptAt: { $ne: null, $lte: now } },
      {
        status: "sending",
        $or: [
          { processingLeaseUntil: { $lte: now } },
          { processingLeaseUntil: null },
        ],
      },
    ],
  }).select("_id");

  if (dueEmails.length === 0) return [];

  console.log("[Email Cron] Found " + dueEmails.length + " due or recoverable email(s).");
  const results = [];

  for (const email of dueEmails) {
    const result = await dispatch(email._id, { source: "cron", now });
    results.push(result);
    if (result.claimed && result.completed && result.scheduledEmail) {
      console.log(
        "[Email Cron] Email " + email._id + " completed: " +
        result.scheduledEmail.sentCount + " sent, " +
        result.scheduledEmail.failedCount + " failed."
      );
    }
  }

  return results;
}

cron.schedule("* * * * *", async () => {
  try {
    await runDueScheduledEmails();
  } catch (err) {
    console.error("[Email Cron] Error during scheduled run:", err);
  }
});

console.log("[Email Cron] Scheduler started — checking every minute for due emails.");

module.exports = {
  resolveRecipients,
  runDueScheduledEmails,
  executeScheduledEmail: (scheduledEmail) =>
    dispatchScheduledEmail(scheduledEmail._id, { source: "cron" }),
};
