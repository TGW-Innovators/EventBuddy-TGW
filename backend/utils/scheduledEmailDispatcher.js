const { randomUUID } = require("crypto");
const ScheduledEmail = require("../models/ScheduledEmail");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const { sendMailHelper } = require("./emailService");

const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 60 * 1000;
const DEFAULT_RETRY_BASE_DELAY_MS = 60 * 1000;
const DEFAULT_RETRY_MAX_DELAY_MS = 30 * 60 * 1000;
const DEFAULT_MAX_RETRY_ATTEMPTS = 5;

function isPermanentBounceError(err) {
  if (!err) return false;
  const code = Number(err.responseCode ?? err.statusCode ?? err.status);
  if ([550, 551, 552, 553, 554].includes(code)) return true;
  const msg = String(err.message || "").toLowerCase();
  return (
    msg.includes("permanent bounce") ||
    msg.includes("user unknown") ||
    msg.includes("mailbox unavailable") ||
    msg.includes("invalid recipient") ||
    msg.includes("no such user")
  );
}

function computeEmailRetryDelayMs(
  attempt,
  baseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
  maxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
  randomFn = Math.random
) {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.5 + 0.5 * randomFn();
  return Math.max(1, Math.round(exp * jitter));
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
      attemptCount: 0,
      permanentBounce: false,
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
      if (recipient.status === "failed" || recipient.status === "bounced") {
        counts.failedCount += 1;
      }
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
  const retryBaseDelayMs = options.retryBaseDelayMs || DEFAULT_RETRY_BASE_DELAY_MS;
  const retryMaxDelayMs = options.retryMaxDelayMs || DEFAULT_RETRY_MAX_DELAY_MS;
  const defaultMaxRetryAttempts = options.maxRetryAttempts || DEFAULT_MAX_RETRY_ATTEMPTS;
  const randomFn = options.randomFn || Math.random;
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
            { status: "failed", nextRetryAt: { $lte: now } },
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
              "deliveryRecipients.$[recipient].attemptCount": details.attemptCount ?? recipient.attemptCount ?? 0,
              "deliveryRecipients.$[recipient].permanentBounce": Boolean(details.permanentBounce),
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
      recipient.attemptCount = details.attemptCount ?? recipient.attemptCount ?? 0;
      recipient.permanentBounce = Boolean(details.permanentBounce);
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
        attemptCount: recipient.attemptCount || 0,
        permanentBounce: Boolean(recipient.permanentBounce),
        lastError: recipient.lastError || "",
        sentAt: recipient.sentAt || null,
      }));

      // Freeze the target list before the first delivery so recovery resumes the same dispatch.
      if (recipients.length === 0) {
        recipients = normalizeRecipients(await resolve(email));
        await renewLease();

        if (recipients.length === 0) {
          const result = await Model.updateOne(lockFilter, {
            $set: {
              // Zero resolved recipients is not a successful delivery.
              status: "no_recipients",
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
        if (recipient.status === "sent" || recipient.permanentBounce || recipient.status === "bounced") {
          continue;
        }

        await renewLease();

        // A failed recipient becomes eligible for retry; already delivered recipients are never resent.
        if (recipient.status === "failed") counts.failedCount = Math.max(0, counts.failedCount - 1);
        const nextAttemptCount = (recipient.attemptCount || 0) + 1;
        await updateRecipient(
          recipient,
          "sending",
          {
            attemptCount: nextAttemptCount,
            permanentBounce: false,
            lastError: "",
            sentAt: null,
          },
          counts
        );

        let deliveryError = null;
        try {
          await sendMail({
            to: recipient.email,
            subject: email.subject,
            html: email.htmlContent,
            // Send authored HTML only; avoid an unsafe regex-based HTML-to-text conversion.
            // Nodemailer supports HTML-only messages without a separate text part.
          });
        } catch (error) {
          deliveryError = error;
        }

        if (deliveryError) {
          counts.failedCount += 1;
          const permanentBounce = isPermanentBounceError(deliveryError);
          const reason = String(
            deliveryError.message || "Unknown delivery failure"
          ).slice(0, 1000);
          await updateRecipient(
            recipient,
            permanentBounce ? "bounced" : "failed",
            {
              attemptCount: nextAttemptCount,
              permanentBounce,
              lastError: reason,
              sentAt: null,
            },
            counts
          );
          console.error(
            "[Email Scheduler] Delivery failed for scheduled email " + id +
              " (recipient #" + (index + 1) + "): " + reason
          );
        } else {
          counts.sentCount += 1;
          await updateRecipient(
            recipient,
            "sent",
            {
              attemptCount: nextAttemptCount,
              permanentBounce: false,
              lastError: "",
              sentAt: clock(),
            },
            counts
          );
        }
      }

      const finalCounts = countRecipientStates(recipients);
      const errors = recipients
        .map((recipient, index) =>
          recipient.status === "failed" || recipient.status === "bounced"
            ? "Recipient #" + (index + 1) + ": " + recipient.lastError
            : null
        )
        .filter(Boolean)
        .slice(0, 10);
      const completedAt = clock();
      const finalStatus = finalCounts.failedCount > 0 ? "failed" : "sent";
      const hasRetryableFailures = recipients.some(
        (r) => r.status === "failed" && !r.permanentBounce
      );
      const maxAttempts = email.maxRetryAttempts || defaultMaxRetryAttempts;
      const attemptsSoFar = email.dispatchAttempts || 1;
      const nextRetryAt =
        finalStatus === "failed" &&
        hasRetryableFailures &&
        attemptsSoFar < maxAttempts
          ? new Date(
              completedAt.getTime() +
                computeEmailRetryDelayMs(
                  attemptsSoFar,
                  retryBaseDelayMs,
                  retryMaxDelayMs,
                  randomFn
                )
            )
          : null;

      const result = await Model.updateOne(lockFilter, {
        $set: {
          status: finalStatus,
          sentAt: completedAt,
          sentCount: finalCounts.sentCount,
          failedCount: finalCounts.failedCount,
          nextRetryAt,
          errorLog: errors.join("\n"),
          processingToken: null,
          processingStartedAt: null,
          processingLeaseUntil: null,
        },
      });
      if (!result || result.matchedCount === 0) throw new ClaimLostError();

      return {
        claimed: true,
        completed: true,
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

  return { dispatchScheduledEmail, cancelScheduledEmail };
}

const defaultDispatcher = createScheduledEmailDispatcher();

module.exports = {
  createScheduledEmailDispatcher,
  dispatchScheduledEmail: defaultDispatcher.dispatchScheduledEmail,
  cancelScheduledEmail: defaultDispatcher.cancelScheduledEmail,
  resolveRecipients,
  normalizeRecipients,
  countRecipientStates,
  isPermanentBounceError,
  computeEmailRetryDelayMs,
  DEFAULT_LEASE_MS,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_RETRY_BASE_DELAY_MS,
  DEFAULT_RETRY_MAX_DELAY_MS,
  DEFAULT_MAX_RETRY_ATTEMPTS,
};
