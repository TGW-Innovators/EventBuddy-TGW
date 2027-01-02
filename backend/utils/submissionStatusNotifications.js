const { z } = require("zod");
const Registration = require("../models/Registration");
const emailService = require("./emailService");

const emailSchema = z.string().email();
const normalizeEmail = (value) => {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  return emailSchema.safeParse(email).success ? email : "";
};

const referenceId = (value) => value?._id || value;

/**
 * The registration, not Submission.teamMembers (which lacks invite status),
 * is the authority for confirmed team members. For older submissions with no
 * registration reference, match only the current lead or an accepted member
 * of the same event. Do not guess when the legacy match is ambiguous.
 */
async function resolveSubmissionStatusRecipients(submission, model = Registration) {
  const event = referenceId(submission.event);
  const registration = referenceId(submission.registration);
  const participant = referenceId(submission.participant);
  const participantEmail = normalizeEmail(submission.participant?.email);
  if (!event || (!registration && !participant)) return [];

  const filter = { event, status: "registered" };
  if (registration) {
    filter._id = registration;
  } else {
    filter.$or = [
      { participant },
      { teamMembers: { $elemMatch: { status: "accepted", user: participant } } },
      ...(participantEmail
        ? [{ teamMembers: { $elemMatch: {
            status: "accepted", user: null, email: participantEmail,
          } } }]
        : []),
    ];
  }

  const registrations = await model.find(filter)
    .select("participant registrationType teamMembers")
    .populate("participant", "email")
    .limit(2)
    .lean();

  // Missing, inactive or ambiguous registrations are not reliable evidence
  // that the original submitter still belongs to a confirmed team or solo
  // registration. Fail closed rather than notifying a former invitee.
  if (registrations.length !== 1) return [];

  const current = registrations[0];
  const addresses = [current.participant?.email];
  if (current.registrationType === "team") {
    for (const member of current.teamMembers || []) {
      if (member.status === "accepted") addresses.push(member.email);
    }
  }

  return [...new Set(addresses.map(normalizeEmail).filter(Boolean))];
}

/**
 * Best-effort delivery after the status update commits. Each recipient gets
 * a separate message; never expose addresses or provider error bodies in logs.
 */
async function notifySubmissionStatus(submission, status, {
  model = Registration,
  sendMail = emailService.sendMailHelper,
  logger = console,
} = {}) {
  let recipients;
  try {
    recipients = await resolveSubmissionStatusRecipients(submission, model);
  } catch {
    const outcome = { recipientCount: 0, sentCount: 0, failedCount: 0, lookupFailed: true };
    logger.warn("Submission status notification recipient lookup failed", outcome);
    return outcome;
  }

  const results = await Promise.allSettled(recipients.map(async (to) => {
    await sendMail({
      to,
      subject: `New Status Update for ${submission.projectTitle}`,
      text: `Your submission status for ${submission.projectTitle} has been updated to: ${status}.`,
    });
  }));

  const sentCount = results.filter((result) => result.status === "fulfilled").length;
  const outcome = {
    recipientCount: recipients.length,
    sentCount,
    failedCount: recipients.length - sentCount,
    lookupFailed: false,
  };
  if (outcome.failedCount) {
    logger.warn("Submission status notification delivery completed with failures", outcome);
  } else {
    logger.info("Submission status notification delivery completed", outcome);
  }
  return outcome;
}

module.exports = { resolveSubmissionStatusRecipients, notifySubmissionStatus };
