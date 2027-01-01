const { randomUUID } = require("crypto");
const Announcement = require("../models/Announcement");
const Event = require("../models/Event");
const emailService = require("./emailService");
const { escapeHtml, escapeHtmlWithBreaks } = require("./emailSanitizer");

const DEFAULT_ANNOUNCEMENT_EMAIL_CONCURRENCY = 5;
const MIN_ANNOUNCEMENT_EMAIL_CONCURRENCY = 1;
const MAX_ANNOUNCEMENT_EMAIL_CONCURRENCY = 50;
const MAX_LAST_ERROR_LENGTH = 500;
const MAX_ERROR_SUMMARY_LENGTH = 2000;
const DEFAULT_LEASE_DURATION_MS = 5 * 60 * 1000;
const DEFAULT_SCAN_INTERVAL_MS = 30 * 1000;

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function recalculateCounts(delivery) {
  let queuedCount = 0;
  let sentCount = 0;
  let failedCount = 0;

  for (const recipient of delivery.recipients || []) {
    if (recipient.status === "sent") sentCount += 1;
    else if (recipient.status === "failed") failedCount += 1;
    else queuedCount += 1;
  }

  delivery.totalRecipients = (delivery.recipients || []).length;
  delivery.queuedCount = queuedCount;
  delivery.sentCount = sentCount;
  delivery.failedCount = failedCount;
  return delivery;
}

/**
 * Resolve a safe, bounded concurrency limit for announcement email delivery.
 * Missing/invalid values fall back to the default (5). Numeric values are
 * clamped to the supported 1..50 range.
 */
function resolveAnnouncementEmailConcurrency(rawValue) {
  const candidate =
    rawValue === undefined ? process.env.ANNOUNCEMENT_EMAIL_CONCURRENCY : rawValue;

  if (candidate === undefined || candidate === null || candidate === "") {
    return DEFAULT_ANNOUNCEMENT_EMAIL_CONCURRENCY;
  }

  const parsed =
    typeof candidate === "number"
      ? Number.parseInt(String(candidate), 10)
      : Number.parseInt(String(candidate).trim(), 10);

  if (!Number.isFinite(parsed)) {
    return DEFAULT_ANNOUNCEMENT_EMAIL_CONCURRENCY;
  }

  return Math.min(
    MAX_ANNOUNCEMENT_EMAIL_CONCURRENCY,
    Math.max(MIN_ANNOUNCEMENT_EMAIL_CONCURRENCY, parsed)
  );
}

/**
 * Run `worker` for each item with at most `limit` concurrent invocations.
 * A rejected worker call is captured in the returned settled results and never
 * prevents remaining items from being processed.
 */
async function runWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];

  const safeLimit = resolveAnnouncementEmailConcurrency(limit);
  const results = new Array(list.length);
  let nextIndex = 0;

  const runWorkerLoop = async () => {
    while (nextIndex < list.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;

      try {
        const value = await worker(list[currentIndex], currentIndex);
        results[currentIndex] = { status: "fulfilled", value };
      } catch (reason) {
        results[currentIndex] = { status: "rejected", reason };
      }
    }
  };

  const workerCount = Math.min(safeLimit, list.length);
  await Promise.all(
    Array.from({ length: workerCount }, () => runWorkerLoop())
  );

  return results;
}

function normalizeAnnouncementRecipients(recipients) {
  const seen = new Set();
  const normalized = [];

  for (const entry of Array.isArray(recipients) ? recipients : []) {
    if (!entry) continue;

    const rawEmail = typeof entry === "string" ? entry : entry.email;
    if (!rawEmail || typeof rawEmail !== "string") continue;

    const email = rawEmail.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);

    const rawName =
      typeof entry === "object" && entry.name !== null && entry.name !== undefined
        ? String(entry.name).trim()
        : "";

    normalized.push({
      email,
      name: rawName || "Participant",
      status: "queued",
      lastError: "",
      sentAt: null,
    });
  }

  return normalized;
}

/**
 * Produce a bounded, single-line, secret-free error message suitable for
 * persistence and API exposure.
 */
function sanitizeDeliveryError(error) {
  let rawMessage = "";

  if (error instanceof Error) {
    rawMessage = error.message || error.name || "";
  } else if (typeof error === "string") {
    rawMessage = error;
  } else if (error && typeof error === "object") {
    if (typeof error.message === "string") rawMessage = error.message;
    else if (error.error && typeof error.error.message === "string") {
      rawMessage = error.error.message;
    }
  }

  if (!rawMessage || typeof rawMessage !== "string") {
    return "Email delivery failed";
  }

  let sanitized = rawMessage
    .split(/\r?\n/)
    .filter((line) => !/^\s*at\s+/.test(line))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!sanitized) return "Email delivery failed";

  sanitized = sanitized
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd|authorization)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1=[REDACTED]"
    )
    .replace(
      /([?&](?:api[_-]?key|key|token|access[_-]?token|secret|password)=)[^&\s]+/gi,
      "$1[REDACTED]"
    )
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[REDACTED]@");

  if (sanitized.length > MAX_LAST_ERROR_LENGTH) {
    sanitized = sanitized.slice(0, MAX_LAST_ERROR_LENGTH);
  }

  return sanitized || "Email delivery failed";
}

function snapshotDelivery(delivery) {
  return {
    status: delivery.status,
    concurrencyLimit: delivery.concurrencyLimit,
    totalRecipients: delivery.totalRecipients,
    queuedCount: delivery.queuedCount,
    sentCount: delivery.sentCount,
    failedCount: delivery.failedCount,
    startedAt: delivery.startedAt ? new Date(delivery.startedAt) : null,
    completedAt: delivery.completedAt ? new Date(delivery.completedAt) : null,
    errorSummary: delivery.errorSummary || "",
    recipients: delivery.recipients.map((recipient) => ({
      email: recipient.email,
      name: recipient.name,
      status: recipient.status,
      lastError: recipient.lastError || "",
      sentAt: recipient.sentAt ? new Date(recipient.sentAt) : null,
    })),
  };
}

function buildErrorSummary(delivery) {
  if (delivery.failedCount === 0) return "";

  const firstFailed = delivery.recipients.find(
    (recipient) => recipient.status === "failed"
  );
  const firstError = firstFailed?.lastError || "Unknown email delivery error";
  const prefix =
    delivery.sentCount === 0
      ? `All ${delivery.totalRecipients} email deliveries failed.`
      : `${delivery.failedCount} of ${delivery.totalRecipients} email deliveries failed.`;

  return `${prefix} First error: ${firstError}`.slice(
    0,
    MAX_ERROR_SUMMARY_LENGTH
  );
}

/**
 * Queue an immediate announcement email broadcast with bounded concurrency and
 * persisted per-recipient delivery state.
 *
 * Returns the initial delivery snapshot. Provider calls run in the background
 * after the initial queued state has been persisted.
 */
async function queueAnnouncementEmailDelivery({
  announcement,
  event,
  recipients,
  title,
  body,
  concurrency,
  sendMail,
  persist,
  escapeHtml: escapeHtmlFn = escapeHtml,
  escapeHtmlWithBreaks: escapeHtmlWithBreaksFn = escapeHtmlWithBreaks,
} = {}) {
  if (!announcement || typeof announcement !== "object") {
    throw new Error("An announcement document is required.");
  }

  const concurrencyLimit = resolveAnnouncementEmailConcurrency(concurrency);
  const normalizedRecipients = normalizeAnnouncementRecipients(recipients);
  const now = new Date();

  const delivery = {
    status: "queued",
    concurrencyLimit,
    totalRecipients: normalizedRecipients.length,
    queuedCount: normalizedRecipients.length,
    sentCount: 0,
    failedCount: 0,
    startedAt: null,
    completedAt: null,
    errorSummary: "",
    recipients: normalizedRecipients.map((recipient) => ({ ...recipient })),
  };

  const persistDelivery =
    typeof persist === "function"
      ? persist
      : async (state) => {
          announcement.emailDelivery = state;
          if (typeof announcement.save === "function") {
            await announcement.save();
          }
        };

  const sendMailFn =
    typeof sendMail === "function"
      ? sendMail
      : (mailOptions) => emailService.sendMailHelper(mailOptions);

  const writeDelivery = async (state) => {
    const snapshot = snapshotDelivery(state);
    announcement.emailDelivery = snapshot;
    await persistDelivery(snapshot);
    return snapshot;
  };

  const eventTitle =
    event && event.title !== undefined && event.title !== null
      ? String(event.title)
      : "";
  const safeTitle = title === undefined || title === null ? "" : String(title);
  const safeBody = body === undefined || body === null ? "" : String(body);

  // Zero recipients completes immediately with no background work.
  if (delivery.totalRecipients === 0) {
    delivery.status = "completed";
    delivery.completedAt = now;
    return writeDelivery(delivery);
  }

  const queuedSnapshot = snapshotDelivery(delivery);
  await writeDelivery(delivery);

  let persistChain = Promise.resolve();
  const queuePersist = (state) => {
    const snapshot = snapshotDelivery(state);
    announcement.emailDelivery = snapshot;
    persistChain = persistChain.then(async () => {
      try {
        await persistDelivery(snapshot);
      } catch (persistError) {
        console.error(
          "[Announcements] Failed to persist announcement email delivery:",
          sanitizeDeliveryError(persistError)
        );
      }
    });
    return persistChain;
  };

  const runDelivery = async () => {
    try {
      delivery.status = "sending";
      delivery.startedAt = new Date();
      queuePersist(delivery);

      const safeEventTitle = escapeHtmlFn(eventTitle);
      const safeBodyHtml = escapeHtmlWithBreaksFn(safeBody);
      const subject = `[${eventTitle}] ${safeTitle}`;

      await runWithConcurrency(
        delivery.recipients,
        delivery.concurrencyLimit,
        async (recipient, index) => {
          try {
            await sendMailFn({
              to: recipient.email,
              subject,
              text: `Hello ${recipient.name},\n\n${safeBody}\n\n— ${eventTitle} Organizer Team`,
              html: `<p>Hello <strong>${escapeHtmlFn(
                recipient.name
              )}</strong>,</p><p>${safeBodyHtml}</p><p>— <em>${safeEventTitle} Organizer Team</em></p>`,
            });
            recipient.status = "sent";
            recipient.lastError = "";
            recipient.sentAt = new Date();
            delivery.sentCount += 1;
          } catch (deliveryError) {
            recipient.status = "failed";
            recipient.sentAt = null;
            recipient.lastError = sanitizeDeliveryError(deliveryError);
            delivery.failedCount += 1;
            console.error(
              `[Announcements] Email delivery failed for announcement ${
                announcement._id ? String(announcement._id) : "(new)"
              } (recipient #${index + 1}).`
            );
          } finally {
            delivery.queuedCount = Math.max(
              0,
              delivery.totalRecipients -
                delivery.sentCount -
                delivery.failedCount
            );
            queuePersist(delivery);
          }
        }
      );

      await persistChain;

      delivery.queuedCount = Math.max(
        0,
        delivery.totalRecipients - delivery.sentCount - delivery.failedCount
      );
      if (delivery.failedCount === 0) {
        delivery.status = "completed";
      } else if (delivery.sentCount > 0) {
        delivery.status = "partial_failure";
      } else {
        delivery.status = "failed";
      }
      delivery.completedAt = new Date();
      delivery.errorSummary = buildErrorSummary(delivery);

      await queuePersist(delivery);
      await persistChain;
    } catch (backgroundError) {
      console.error(
        "[Announcements] Announcement email delivery worker error:",
        sanitizeDeliveryError(backgroundError)
      );
      try {
        delivery.queuedCount = Math.max(
          0,
          delivery.totalRecipients - delivery.sentCount - delivery.failedCount
        );
        if (delivery.status !== "completed" && delivery.status !== "partial_failure") {
          delivery.status = "failed";
        }
        if (!delivery.completedAt) delivery.completedAt = new Date();
        if (!delivery.errorSummary) {
          delivery.errorSummary = sanitizeDeliveryError(backgroundError);
        }
        await queuePersist(delivery);
        await persistChain;
      } catch (persistError) {
        console.error(
          "[Announcements] Failed to persist failed announcement delivery:",
          sanitizeDeliveryError(persistError)
        );
      }
    }
  };

  const scheduleBackground = (fn) => {
    if (typeof setImmediate === "function") {
      setImmediate(fn);
    } else {
      setTimeout(fn, 0);
    }
  };

  if (typeof persist !== "function" && typeof sendMail !== "function") {
    scheduleBackground(() => {
      announcementEmailWorker.processNext().catch((backgroundError) => {
        console.error(
          "[Announcements] Unhandled announcement email worker error:",
          sanitizeDeliveryError(backgroundError)
        );
      });
    });
    return queuedSnapshot;
  }

  scheduleBackground(() => {
    runDelivery().catch((backgroundError) => {
      console.error(
        "[Announcements] Unhandled announcement email delivery error:",
        sanitizeDeliveryError(backgroundError)
      );
    });
  });

  return queuedSnapshot;
}

class AnnouncementEmailWorker {
  constructor(options = {}) {
    this.isProcessing = false;
    this.autoDrain = options.autoDrain ?? true;
    this.leaseDurationMs = positiveInteger(
      options.leaseDurationMs ?? process.env.ANNOUNCEMENT_EMAIL_LEASE_MS,
      DEFAULT_LEASE_DURATION_MS
    );
    this.scanIntervalMs = positiveInteger(
      options.scanIntervalMs ?? process.env.ANNOUNCEMENT_EMAIL_SCAN_INTERVAL_MS,
      DEFAULT_SCAN_INTERVAL_MS
    );
    this.sendMail =
      typeof options.sendMail === "function"
        ? options.sendMail
        : (mailOptions) => emailService.sendMailHelper(mailOptions);
    this.escapeHtml = options.escapeHtml || escapeHtml;
    this.escapeHtmlWithBreaks =
      options.escapeHtmlWithBreaks || escapeHtmlWithBreaks;
    this.bootTimer = null;
    this.scanTimer = null;

    if (options.autoStart ?? process.env.NODE_ENV !== "test") {
      this.start();
    }
  }

  start() {
    if (this.scanTimer) return;

    this.bootTimer = setTimeout(() => {
      console.log(
        "[Announcements] Starting startup recovery scan for pending announcement emails..."
      );
      this.processNext();
    }, 5000);
    if (typeof this.bootTimer.unref === "function") {
      this.bootTimer.unref();
    }

    this.scanTimer = setInterval(() => {
      this.processNext();
    }, this.scanIntervalMs);
    if (typeof this.scanTimer.unref === "function") {
      this.scanTimer.unref();
    }
  }

  stop() {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    if (this.scanTimer) clearInterval(this.scanTimer);
    this.bootTimer = null;
    this.scanTimer = null;
  }

  async claimNext(now = new Date()) {
    const leaseToken = randomUUID();
    const leaseUntil = new Date(now.getTime() + this.leaseDurationMs);

    const announcement = await Announcement.findOneAndUpdate(
      {
        $or: [
          { "emailDelivery.status": "queued" },
          {
            "emailDelivery.status": "sending",
            $or: [
              { "emailDelivery.processingLeaseUntil": { $lte: now } },
              { "emailDelivery.processingLeaseUntil": null },
              { "emailDelivery.processingLeaseUntil": { $exists: false } },
            ],
          },
        ],
      },
      {
        $set: {
          "emailDelivery.status": "sending",
          "emailDelivery.processingToken": leaseToken,
          "emailDelivery.processingClaimedAt": now,
          "emailDelivery.processingLeaseUntil": leaseUntil,
        },
      },
      { sort: { createdAt: 1 }, returnDocument: "after" }
    );

    if (!announcement) return null;
    return { announcement, leaseToken };
  }

  async persistFenced(announcementId, leaseToken, delivery, { finalize = false } = {}) {
    const snapshot = snapshotDelivery(delivery);
    const now = new Date();
    const setFields = {
      "emailDelivery.status": snapshot.status,
      "emailDelivery.concurrencyLimit": snapshot.concurrencyLimit,
      "emailDelivery.totalRecipients": snapshot.totalRecipients,
      "emailDelivery.queuedCount": snapshot.queuedCount,
      "emailDelivery.sentCount": snapshot.sentCount,
      "emailDelivery.failedCount": snapshot.failedCount,
      "emailDelivery.startedAt": snapshot.startedAt,
      "emailDelivery.completedAt": snapshot.completedAt,
      "emailDelivery.errorSummary": snapshot.errorSummary,
      "emailDelivery.recipients": snapshot.recipients,
      ...(finalize
        ? {
            "emailDelivery.processingToken": null,
            "emailDelivery.processingClaimedAt": null,
            "emailDelivery.processingLeaseUntil": null,
          }
        : {
            "emailDelivery.processingClaimedAt": now,
            "emailDelivery.processingLeaseUntil": new Date(
              now.getTime() + this.leaseDurationMs
            ),
          }),
    };

    const result = await Announcement.updateOne(
      {
        _id: announcementId,
        "emailDelivery.status": "sending",
        "emailDelivery.processingToken": leaseToken,
      },
      { $set: setFields }
    );

    return !result || result.matchedCount !== 0;
  }

  async processClaimed(announcement, leaseToken) {
    const existing = announcement.emailDelivery || {};
    const recipients = (existing.recipients || []).map((recipient) => ({
      email: recipient.email,
      name: recipient.name || "Participant",
      status: recipient.status || "queued",
      lastError: recipient.lastError || "",
      sentAt: recipient.sentAt ? new Date(recipient.sentAt) : null,
    }));

    const delivery = {
      status: "sending",
      concurrencyLimit: resolveAnnouncementEmailConcurrency(
        existing.concurrencyLimit
      ),
      totalRecipients: recipients.length,
      queuedCount: 0,
      sentCount: 0,
      failedCount: 0,
      startedAt: existing.startedAt ? new Date(existing.startedAt) : new Date(),
      completedAt: null,
      errorSummary: existing.errorSummary || "",
      recipients,
    };
    recalculateCounts(delivery);

    let eventTitle = "";
    if (announcement.event) {
      const eventQuery = Event.findById(announcement.event);
      const eventDoc =
        eventQuery && typeof eventQuery.select === "function"
          ? await eventQuery.select("title")
          : await eventQuery;
      eventTitle = eventDoc?.title ? String(eventDoc.title) : "";
    }
    const safeTitle =
      announcement.title === undefined || announcement.title === null
        ? ""
        : String(announcement.title);
    const safeBody =
      announcement.body === undefined || announcement.body === null
        ? ""
        : String(announcement.body);
    const safeEventTitle = this.escapeHtml(eventTitle);
    const safeBodyHtml = this.escapeHtmlWithBreaks(safeBody);
    const subject = `[${eventTitle}] ${safeTitle}`;

    // Only deliver recipients still in "queued" state so recovered jobs never
    // re-send emails that already succeeded or terminally failed before restart.
    const pendingRecipients = delivery.recipients.filter(
      (recipient) => recipient.status === "queued"
    );

    let leaseLost = false;
    let persistChain = Promise.resolve();
    const queuePersist = (options = {}) => {
      if (leaseLost) return persistChain;
      persistChain = persistChain.then(async () => {
        if (leaseLost) return;
        try {
          const stillOwned = await this.persistFenced(
            announcement._id,
            leaseToken,
            delivery,
            options
          );
          if (!stillOwned) {
            leaseLost = true;
          }
        } catch (persistError) {
          console.error(
            "[Announcements] Failed to persist recovered announcement email delivery:",
            sanitizeDeliveryError(persistError)
          );
        }
      });
      return persistChain;
    };

    if (pendingRecipients.length > 0) {
      await queuePersist();
      await runWithConcurrency(
        pendingRecipients,
        delivery.concurrencyLimit,
        async (recipient) => {
          if (leaseLost) return;
          try {
            await this.sendMail({
              to: recipient.email,
              subject,
              text: `Hello ${recipient.name},\n\n${safeBody}\n\n— ${eventTitle} Organizer Team`,
              html: `<p>Hello <strong>${this.escapeHtml(
                recipient.name
              )}</strong>,</p><p>${safeBodyHtml}</p><p>— <em>${safeEventTitle} Organizer Team</em></p>`,
            });
            recipient.status = "sent";
            recipient.lastError = "";
            recipient.sentAt = new Date();
          } catch (deliveryError) {
            recipient.status = "failed";
            recipient.sentAt = null;
            recipient.lastError = sanitizeDeliveryError(deliveryError);
          } finally {
            recalculateCounts(delivery);
            queuePersist();
          }
        }
      );
      await persistChain;
    }

    if (leaseLost) {
      return { recovered: false, reason: "lease_lost" };
    }

    recalculateCounts(delivery);
    if (delivery.failedCount === 0) {
      delivery.status = "completed";
    } else if (delivery.sentCount > 0) {
      delivery.status = "partial_failure";
    } else {
      delivery.status = "failed";
    }
    delivery.completedAt = new Date();
    delivery.errorSummary = buildErrorSummary(delivery);

    await queuePersist({ finalize: true });
    await persistChain;

    return {
      recovered: true,
      status: delivery.status,
      sentCount: delivery.sentCount,
      failedCount: delivery.failedCount,
      queuedCount: delivery.queuedCount,
    };
  }

  async processNext(now = new Date()) {
    if (this.isProcessing) return { claimed: false, reason: "busy" };

    this.isProcessing = true;
    let claimed = false;

    try {
      const job = await this.claimNext(now);
      if (!job) return { claimed: false };

      claimed = true;
      const result = await this.processClaimed(job.announcement, job.leaseToken);
      return { claimed: true, ...result };
    } catch (err) {
      console.error(
        "[Announcements] Announcement email recovery worker error:",
        sanitizeDeliveryError(err)
      );
      return { claimed, error: sanitizeDeliveryError(err) };
    } finally {
      this.isProcessing = false;
      if (claimed && this.autoDrain) {
        const scheduleNext =
          typeof setImmediate === "function"
            ? setImmediate
            : (fn) => setTimeout(fn, 0);
        scheduleNext(() => {
          this.processNext().catch((err) => {
            console.error(
              "[Announcements] Announcement email drain error:",
              sanitizeDeliveryError(err)
            );
          });
        });
      }
    }
  }
}

const announcementEmailWorker = new AnnouncementEmailWorker();

module.exports = {
  DEFAULT_ANNOUNCEMENT_EMAIL_CONCURRENCY,
  MIN_ANNOUNCEMENT_EMAIL_CONCURRENCY,
  MAX_ANNOUNCEMENT_EMAIL_CONCURRENCY,
  MAX_LAST_ERROR_LENGTH,
  DEFAULT_LEASE_DURATION_MS,
  DEFAULT_SCAN_INTERVAL_MS,
  resolveAnnouncementEmailConcurrency,
  runWithConcurrency,
  normalizeAnnouncementRecipients,
  sanitizeDeliveryError,
  queueAnnouncementEmailDelivery,
  AnnouncementEmailWorker,
  announcementEmailWorker,
};
