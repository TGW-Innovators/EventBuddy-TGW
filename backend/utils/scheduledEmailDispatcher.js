const { convert } = require("html-to-text");
const { randomUUID } = require("crypto");
const ScheduledEmail = require("../models/ScheduledEmail");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const { sendMailHelper } = require("./emailService");

const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 60 * 1000;

const MAX_ATTEMPTS = 5;
function retryDelay(attempt) {
  return Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** Math.max(0, attempt - 1));
}
function permanentFailure(error) {
  return Number(error.responseCode) >= 500 && Number(error.responseCode) < 600;
}

class ClaimLostError extends Error {
  constructor() {
    super("The scheduled email processing claim is no longer owned by this worker.");
    this.name = "ClaimLostError";
  }
}

/**
 * Resolve one stable recipient list for a scheduled email.
 */
function emailKey(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function registrationRecipients(registration) {
  return [
    registration.participant,
    ...(registration.teamMembers || []).filter((member) => member.status === "accepted"),
  ].filter(Boolean);
}

function uniqueRecipients(recipients) {
  const seen = new Set();
  return recipients.flatMap((recipient) => {
    const email = emailKey(recipient?.email);
    if (!email || seen.has(email)) return [];
    seen.add(email);
    return [{ email, name: String(recipient.name || "").trim() }];
  });
}

async function resolveRecipients(scheduledEmail) {
  const { targetAudience, customRecipients, event } = scheduledEmail;

  if (targetAudience === "custom") return uniqueRecipients(customRecipients || []);
  if (!["all_registered", "shortlisted", "rejected"].includes(targetAudience)) return [];

  const registrations = await Registration.find({
    event,
    status: "registered",
  }).populate("participant", "name email");

  if (targetAudience === "all_registered") {
    return uniqueRecipients(registrations.flatMap(registrationRecipients));
  }

  const submissions = await Submission.find({
    event,
    shortlistStatus: targetAudience,
  }).populate("participant", "name email");

  // Submission snapshots omit invitation status and may contain pending or
  // declined members. Match the submitter to a confirmed registration instead.
  const byParticipant = new Map();
  const byEmail = new Map();
  for (const registration of registrations) {
    const leader = registration.participant;
    if (leader?._id) byParticipant.set(String(leader._id), registration);
    for (const member of registrationRecipients(registration)) {
      const email = emailKey(member.email);
      if (email) byEmail.set(email, registration);
      if (member.user) byParticipant.set(String(member.user), registration);
    }
  }

  return uniqueRecipients(submissions.flatMap((submission) => {
    const participant = submission.participant;
    if (!participant) return [];
    const registration = (participant._id && byParticipant.get(String(participant._id)))
      || byEmail.get(emailKey(participant.email));
    // Without a confirmed registration, do not trust snapshot team addresses.
    return registration ? registrationRecipients(registration) : [];
  }));
}

function normalizeRecipients(recipients) {
  const seen = new Set();
  const normalized = [];

  for (const recipient of recipients || []) {
    const email = String(recipient.email || "").trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    normalized.push({
      email,
      name: String(recipient.name || "").trim(),
      status: "pending",
      lastError: "",
      sentAt: null,
    });
  }

  return normalized;
}

function countRecipientStates(recipients) {
  return recipients.reduce(
    (counts, recipient) => {
      if (recipient.status === "sent") counts.sentCount += 1;
      if (recipient.status === "failed") counts.failedCount += 1;
      return counts;
    },
    { sentCount: 0, failedCount: 0 }
  );
}

function createScheduledEmailDispatcher(options = {}) {
  const Model = options.model || ScheduledEmail;
  const resolve = options.resolveRecipients || resolveRecipients;
  const sendMail = options.sendMail || sendMailHelper;
  const leaseMs = options.leaseMs || DEFAULT_LEASE_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs || DEFAULT_HEARTBEAT_INTERVAL_MS;
  const clock = options.clock || (() => new Date());

  async function dispatchScheduledEmail(id, dispatchOptions = {}) {
    const source = dispatchOptions.source || "cron";
    const now = dispatchOptions.now || clock();
    const token = randomUUID();
    const staleSending = {
      status: "sending",
      $or: [
        { processingLeaseUntil: { $lte: now } },
        { processingLeaseUntil: null },
      ],
    };
    const eligibleStates =
      source === "manual"
        ? [
            { status: "scheduled" },
            { status: "failed" },
            // A no-recipient dispatch delivered nothing, so Send Now may
            // retry it once the audience has eligible recipients.
            { status: "no_recipients" },
            staleSending,
          ]
        : [
            { status: "scheduled", scheduledAt: { $lte: now } },
            { status: "failed", nextAttemptAt: { $ne: null, $lte: now } },
            staleSending,
          ];

    // This is the single atomic gate used by both the cron worker and Send Now.
    const email = await Model.findOneAndUpdate(
      { _id: id, $or: eligibleStates },
      {
        $set: {
          status: "sending",
          processingToken: token,
          processingStartedAt: now,
          processingLeaseUntil: new Date(now.getTime() + leaseMs),
        },
        $inc: { dispatchAttempts: 1 },
      },
      { new: true }
    );

    if (!email) {
      const current = await Model.findById(id);
      return {
        claimed: false,
        status: current ? current.status : "not_found",
        scheduledEmail: current,
      };
    }

    const lockFilter = {
      _id: id,
      status: "sending",
      processingToken: token,
    };
    let leaseLost = false;
    let heartbeatRunning = false;

    const renewLease = async () => {
      if (leaseLost) throw new ClaimLostError();
      let result;
      try {
        result = await Model.updateOne(lockFilter, {
          $set: { processingLeaseUntil: new Date(clock().getTime() + leaseMs) },
        });
      } catch (error) {
        leaseLost = true;
        throw new ClaimLostError();
      }
      if (!result || result.matchedCount === 0) {
        leaseLost = true;
        throw new ClaimLostError();
      }
    };

    const heartbeat = setInterval(async () => {
      if (heartbeatRunning || leaseLost) return;
      heartbeatRunning = true;
      try {
        const result = await Model.updateOne(lockFilter, {
          $set: { processingLeaseUntil: new Date(clock().getTime() + leaseMs) },
        });
        if (!result || result.matchedCount === 0) leaseLost = true;
      } catch (error) {
        // Stop sending if the lease cannot be renewed. The expired lease can be recovered later.
        leaseLost = true;
        console.error("[Email Scheduler] Could not renew processing lease:", error.message);
      } finally {
        heartbeatRunning = false;
      }
    }, heartbeatIntervalMs);
    if (typeof heartbeat.unref === "function") heartbeat.unref();

    const updateRecipient = async (recipient, status, details, counts) => {
      let result;
      try {
        result = await Model.updateOne(
          lockFilter,
          {
            $set: {
              "deliveryRecipients.$[recipient].status": status,
              "deliveryRecipients.$[recipient].attempts": recipient.attempts || 0,
              "deliveryRecipients.$[recipient].terminal": Boolean(recipient.terminal),
              "deliveryRecipients.$[recipient].nextAttemptAt": recipient.nextAttemptAt || null,
              "deliveryRecipients.$[recipient].lastError": details.lastError || "",
              "deliveryRecipients.$[recipient].sentAt": details.sentAt || null,
              sentCount: counts.sentCount,
              failedCount: counts.failedCount,
            },
          },
          { arrayFilters: [{ "recipient.email": recipient.email }] }
        );
      } catch (error) {
        leaseLost = true;
        throw new ClaimLostError();
      }

      if (!result || result.matchedCount === 0) {
        leaseLost = true;
        throw new ClaimLostError();
      }
      recipient.status = status;
      recipient.lastError = details.lastError || "";
      recipient.sentAt = details.sentAt || null;
    };

    let recipients = [];
    const readLatest = async () => {
      try {
        return await Model.findById(id);
      } catch (error) {
        return null;
      }
    };

    try {
      recipients = Array.from(email.deliveryRecipients || []).map((recipient) => ({
        email: String(recipient.email || "").trim().toLowerCase(),
        name: recipient.name || "",
        status: recipient.status || "pending",
        attempts: recipient.attempts || 0,
        terminal: Boolean(recipient.terminal),
        nextAttemptAt: recipient.nextAttemptAt || null,
        lastError: recipient.lastError || "",
        sentAt: recipient.sentAt || null,
      }));

      // Recovery uses the saved audience. A manual retry may refresh it when
      // every recipient was skipped and no messages were sent.
      const retryingSkippedAudience = source === "manual" &&
        recipients.length > 0 &&
        recipients.every((recipient) => recipient.status === "skipped");
      if (recipients.length === 0 || retryingSkippedAudience) {
        recipients = normalizeRecipients(await resolve(email));
        await renewLease();

        if (recipients.length === 0) {
          const result = await Model.updateOne(lockFilter, {
            $set: {
              // Zero resolved recipients is not a successful delivery.
              status: "no_recipients",
              deliveryRecipients: [],
              nextAttemptAt: null,
              sentAt: null,
              sentCount: 0,
              failedCount: 0,
              errorLog: "No recipients found for the selected audience.",
              processingToken: null,
              processingStartedAt: null,
              processingLeaseUntil: null,
            },
          });
          if (!result || result.matchedCount === 0) throw new ClaimLostError();
          return {
            claimed: true,
            completed: true,
            noRecipients: true,
            scheduledEmail: await readLatest(),
          };
        }

        const result = await Model.updateOne(lockFilter, {
          $set: {
            deliveryRecipients: recipients,
            sentCount: 0,
            failedCount: 0,
          },
        });
        if (!result || result.matchedCount === 0) throw new ClaimLostError();
        email.deliveryRecipients = recipients;
      }

      let counts = countRecipientStates(recipients);

      for (let index = 0; index < recipients.length; index += 1) {
        const recipient = recipients[index];
        if (recipient.status === "sent" || recipient.status === "skipped" || recipient.terminal) continue;
        if (source !== "manual" && recipient.nextAttemptAt && new Date(recipient.nextAttemptAt) > clock()) continue;
        if (recipient.status === "sending") {
          // A crashed worker may already have submitted this message to SMTP.
          recipient.terminal = true;
          recipient.nextAttemptAt = null;
          counts.failedCount += 1;
          await updateRecipient(recipient, "failed", { lastError: "Delivery outcome unknown; reconcile before resending." }, counts);
          continue;
        }
        recipient.attempts = (recipient.attempts || 0) + 1;
        recipient.nextAttemptAt = null;

        await renewLease();

        // A failed recipient becomes eligible for retry; already delivered recipients are never resent.
        if (recipient.status === "failed") counts.failedCount = Math.max(0, counts.failedCount - 1);
        await updateRecipient(
          recipient,
          "sending",
          { lastError: "", sentAt: null },
          counts
        );

        let deliveryError = null;
        let delivery;
        try {
          delivery = await sendMail({
            to: recipient.email,
            allowUnsubscribe: true,
            subject: email.subject,
            html: email.htmlContent,
            text: convert(email.htmlContent, { wordwrap: false }),
          });
        } catch (error) {
          deliveryError = error;
        }

        if (deliveryError) {
          counts.failedCount += 1;
          recipient.terminal = permanentFailure(deliveryError) || recipient.attempts >= MAX_ATTEMPTS;
          recipient.nextAttemptAt = recipient.terminal ? null : new Date(clock().getTime() + retryDelay(recipient.attempts));
          const reason = "Delivery failed (" + (Number(deliveryError.responseCode) || "provider error") + ")";
          await updateRecipient(
            recipient,
            "failed",
            { lastError: reason, sentAt: null },
            counts
          );
          console.error(
            "[Email Scheduler] Delivery failed for scheduled email " + id +
              " (recipient #" + (index + 1) + "): " + reason
          );
        } else if (delivery?.skipped) {
          recipient.terminal = true;
          await updateRecipient(recipient, "skipped", { lastError: "", sentAt: null }, counts);
        } else {
          counts.sentCount += 1;
          await updateRecipient(
            recipient,
            "sent",
            { lastError: "", sentAt: clock() },
            counts
          );
        }
      }

      const finalCounts = countRecipientStates(recipients);
      const errors = recipients
        .map((recipient, index) =>
          recipient.status === "failed"
            ? "Recipient #" + (index + 1) + ": " + recipient.lastError
            : null
        )
        .filter(Boolean)
        .slice(0, 10);
      const completedAt = clock();
      const allSkipped = recipients.every((recipient) => recipient.status === "skipped");
      const finalStatus = allSkipped ? "no_recipients" : finalCounts.failedCount > 0 ? "failed" : "sent";
      const retryTimes = recipients.filter(r => !r.terminal && r.nextAttemptAt).map(r => new Date(r.nextAttemptAt).getTime());
      const nextAttemptAt = retryTimes.length ? new Date(Math.min(...retryTimes)) : null;
      const result = await Model.updateOne(lockFilter, {
        $set: {
          status: finalStatus,
          nextAttemptAt,
          sentAt: allSkipped ? null : completedAt,
          sentCount: finalCounts.sentCount,
          failedCount: finalCounts.failedCount,
          errorLog: allSkipped ? "All selected recipients opted out of optional emails." : errors.join("\n"),
          processingToken: null,
          processingStartedAt: null,
          processingLeaseUntil: null,
        },
      });
      if (!result || result.matchedCount === 0) throw new ClaimLostError();

      return {
        claimed: true,
        completed: true,
        ...(allSkipped ? { noRecipients: true } : {}),
        scheduledEmail: await readLatest(),
      };
    } catch (error) {
      if (error instanceof ClaimLostError || leaseLost) {
        return {
          claimed: true,
          completed: false,
          lostLease: true,
          scheduledEmail: await readLatest(),
        };
      }

      console.error("[Email Scheduler] Failed processing scheduled email " + id + ":", error);
      try {
        const counts = countRecipientStates(recipients.length ? recipients : email.deliveryRecipients || []);
        await Model.updateOne(lockFilter, {
          $set: {
            status: "failed",
            sentCount: counts.sentCount,
            failedCount: counts.failedCount,
            errorLog: String(error.message || "Unknown scheduler error").slice(0, 4000),
            processingToken: null,
            processingStartedAt: null,
            processingLeaseUntil: null,
          },
        });
      } catch (releaseError) {
        console.error("[Email Scheduler] Could not release failed processing claim:", releaseError);
      }

      return {
        claimed: true,
        completed: true,
        scheduledEmail: await readLatest(),
      };
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function cancelScheduledEmail(id) {
    const cancelledEmail = await Model.findOneAndUpdate(
      { _id: id, status: "scheduled" },
      { $set: { status: "cancelled" } },
      { new: true }
    );

    if (cancelledEmail) {
      return { cancelled: true, status: "cancelled", scheduledEmail: cancelledEmail };
    }

    const current = await Model.findById(id);
    return {
      cancelled: false,
      status: current ? current.status : "not_found",
      scheduledEmail: current,
    };
  }

  // Status and lease are part of the write, so an edit and a claim cannot both win.
  async function editScheduledEmail({ _id, event }, changes) {
    const editedEmail = await Model.findOneAndUpdate(
      { _id, event, status: "scheduled", processingLeaseUntil: null },
      { $set: changes },
      { returnDocument: "after" }
    );

    if (editedEmail) {
      return { edited: true, status: editedEmail.status, scheduledEmail: editedEmail };
    }

    const current = await Model.findById(_id);
    return {
      edited: false,
      status: current ? current.status : "not_found",
      scheduledEmail: current,
    };
  }

  return { dispatchScheduledEmail, cancelScheduledEmail, editScheduledEmail };
}

const defaultDispatcher = createScheduledEmailDispatcher();

module.exports = {
  createScheduledEmailDispatcher,
  dispatchScheduledEmail: defaultDispatcher.dispatchScheduledEmail,
  cancelScheduledEmail: defaultDispatcher.cancelScheduledEmail,
  editScheduledEmail: defaultDispatcher.editScheduledEmail,
  resolveRecipients,
  normalizeRecipients,
  countRecipientStates,
  retryDelay,
  permanentFailure,
  DEFAULT_LEASE_MS,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
};
