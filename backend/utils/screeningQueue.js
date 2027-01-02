const crypto = require("crypto");
const axios = require("axios");
const Submission = require("../models/Submission");
const Track = require("../models/Track");
const { extractText } = require("./textExtractor");
const aiService = require("./aiService");
const { readLocalUpload } = require("./localStoragePaths");
const { buildNextScreeningHistory } = require("./screeningHistory");

const DEFAULT_LEASE_DURATION_MS = 10 * 60 * 1000;
const DEFAULT_SCAN_INTERVAL_MS = 30 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 30 * 1000;

/**
 * Resolve a positive-integer worker setting.
 *
 * Environment values arrive as strings, so validate the complete string
 * (after trimming surrounding whitespace) instead of using
 * `Number.parseInt`, which would silently accept a numeric prefix such as
 * "30000ms" as 30000 or "1.5" as 1. Only a string of decimal digits that
 * converts to a positive safe integer is accepted; trailing text, decimals,
 * exponent/hex notation, signs, zero, negative, and unsafe integers are
 * rejected. Programmatic options may also be numbers, which must already be
 * positive safe integers.
 *
 * A missing or empty value uses the documented default. A present but
 * invalid value also falls back to that default (rather than failing
 * startup), but logs a warning so the fallback is never silent.
 */
const positiveInteger = (value, fallback, name) => {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string" && value.trim() === "") return fallback;

  let parsed = null;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  }

  if (parsed !== null && Number.isSafeInteger(parsed) && parsed > 0) {
    return parsed;
  }

  console.warn(
    `[Screening Queue] Invalid ${name} value ${JSON.stringify(
      String(value).slice(0, 100)
    )}; expected a positive integer, using the default ${fallback}.`
  );
  return fallback;
};

class ScreeningQueue {
  constructor(options = {}) {
    this.isProcessing = false;
    this.extractText = options.extractText || extractText;
    this.autoDrain = options.autoDrain ?? true;
    this.leaseDurationMs = positiveInteger(
      options.leaseDurationMs ?? process.env.AI_SCREENING_LEASE_MS,
      DEFAULT_LEASE_DURATION_MS,
      "AI_SCREENING_LEASE_MS"
    );
    this.scanIntervalMs = positiveInteger(
      options.scanIntervalMs ?? process.env.AI_SCREENING_SCAN_INTERVAL_MS,
      DEFAULT_SCAN_INTERVAL_MS,
      "AI_SCREENING_SCAN_INTERVAL_MS"
    );
    this.maxAttempts = positiveInteger(
      options.maxAttempts ?? process.env.AI_SCREENING_MAX_ATTEMPTS,
      DEFAULT_MAX_ATTEMPTS,
      "AI_SCREENING_MAX_ATTEMPTS"
    );
    this.retryBaseDelayMs = positiveInteger(
      options.retryBaseDelayMs ?? process.env.AI_SCREENING_RETRY_BASE_DELAY_MS,
      DEFAULT_RETRY_BASE_DELAY_MS,
      "AI_SCREENING_RETRY_BASE_DELAY_MS"
    );
    this.heartbeatIntervalMs = positiveInteger(
      options.heartbeatIntervalMs,
      Math.max(1000, Math.floor(this.leaseDurationMs / 3)),
      "heartbeatIntervalMs"
    );
    this.bootTimer = null;
    this.scanTimer = null;

    if (options.autoStart ?? process.env.NODE_ENV !== "test") {
      this.start();
    }
  }

  /**
   * Start a one-time startup scan and a persistent scanner. The interval is
   * important: a job may not have reached its lease expiry when the process
   * first starts, so a single startup call would leave it stranded.
   */
  start() {
    if (this.scanTimer) return;

    this.bootTimer = setTimeout(() => {
      console.log("[Screening Queue] Starting startup recovery scan...");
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

  /**
   * A screening lease is active only while its owner keeps refreshing the
   * claim timestamp. Batch re-screen requests must not reset a live worker.
   */
  hasActiveLease(submission, now = new Date()) {
    const claimedAt = submission?.screeningClaimedAt
      ? new Date(submission.screeningClaimedAt).getTime()
      : NaN;

    return (
      submission?.status === "screening" &&
      submission?.screeningStatus === "processing" &&
      Boolean(submission?.screeningLeaseToken) &&
      Number.isFinite(claimedAt) &&
      now.getTime() - claimedAt < this.leaseDurationMs
    );
  }

  /**
   * Adds a submission to the queue. Do not reset a record currently owned by
   * a worker; stale "screening" records are recovered by the lease scanner.
   */
  async enqueue(submissionId) {
    console.log(`[Screening Queue] Enqueuing submission ${submissionId}`);

    try {
      await Submission.findOneAndUpdate(
        { _id: submissionId, status: { $ne: "screening" } },
        {
          $set: {
            status: "screening_pending",
            shortlistStatus: "pending",
            screeningStatus: "queued",
            screeningAttempts: 0,
            screeningClaimedAt: null,
            screeningLeaseToken: null,
            screeningRetryAt: null,
            screeningLastError: null,
            screeningFailedAt: null,
          },
        },
        { new: true }
      );

      this.processNext();
    } catch (err) {
      console.error("[Screening Queue] Error enqueuing submission:", err);
    }
  }

  /**
   * Refresh the lease while the worker is active. The unique token fences off
   * a worker whose lease has expired and been claimed by another instance.
   */
  startHeartbeat(submissionId, leaseToken) {
    let heartbeatInFlight = false;
    let leaseLost = false;

    const timer = setInterval(async () => {
      if (heartbeatInFlight || leaseLost) return;
      heartbeatInFlight = true;

      try {
        const result = await Submission.updateOne(
          {
            _id: submissionId,
            status: "screening",
            screeningStatus: "processing",
            screeningLeaseToken: leaseToken,
          },
          { $set: { screeningClaimedAt: new Date() } }
        );

        if (result && result.matchedCount === 0) {
          leaseLost = true;
          clearInterval(timer);
        }
      } catch (err) {
        // A transient heartbeat failure is logged; the fencing token still
        // prevents this worker from overwriting a newer owner's result.
        console.error("[Screening Queue] Lease heartbeat failed:", err);
      } finally {
        heartbeatInFlight = false;
      }
    }, this.heartbeatIntervalMs);

    if (typeof timer.unref === "function") {
      timer.unref();
    }

    return {
      stop: () => clearInterval(timer),
      hasLostLease: () => leaseLost,
    };
  }

  async processNext() {
    if (this.isProcessing) return;

    this.isProcessing = true;
    let claimedJob = false;
    let heartbeat = null;
    let submission = null;
    let leaseToken = null;

    try {
      const now = new Date();
      const staleBefore = new Date(now.getTime() - this.leaseDurationMs);

      // A worker that died on its final allowed attempt must not leave the
      // record in "screening" forever. Keep a durable, organizer-actionable
      // failure marker while returning the workflow status to "submitted".
      await Submission.updateMany(
        {
          status: "screening",
          screeningAttempts: { $gte: this.maxAttempts },
          $or: [
            { screeningClaimedAt: { $lte: staleBefore } },
            { screeningClaimedAt: null },
          ],
        },
        {
          $set: {
            status: "submitted",
            screeningStatus: "failed",
            screeningFailedAt: now,
            screeningRetryAt: null,
            screeningLastError:
              `Screening worker lease expired after ${this.maxAttempts} attempts. An organizer can retry screening from the event dashboard.`,
            aiFeedback:
              `AI screening stopped after ${this.maxAttempts} worker attempts. An organizer can retry screening from the event dashboard.`,
          },
          $unset: {
            screeningClaimedAt: 1,
            screeningLeaseToken: 1,
          },
        }
      );

      leaseToken = crypto.randomUUID();

      // MongoDB atomically claims exactly one job. A pending job must be due
      // for retry; a "screening" job is eligible only when its lease expired
      // (or when it was left by a pre-lease version with no claim timestamp).
      submission = await Submission.findOneAndUpdate(
        {
          $and: [
            {
              $or: [
                {
                  status: "screening_pending",
                  $or: [
                    { screeningRetryAt: { $lte: now } },
                    { screeningRetryAt: null },
                  ],
                },
                {
                  status: "screening",
                  $or: [
                    { screeningClaimedAt: { $lte: staleBefore } },
                    { screeningClaimedAt: null },
                  ],
                },
              ],
            },
            {
              $or: [
                { screeningAttempts: { $lt: this.maxAttempts } },
                { screeningAttempts: { $exists: false } },
              ],
            },
          ],
        },
        {
          $set: {
            status: "screening",
            screeningStatus: "processing",
            screeningClaimedAt: now,
            screeningLeaseToken: leaseToken,
            screeningLastError: null,
            screeningFailedAt: null,
          },
          $inc: { screeningAttempts: 1 },
          $unset: { screeningRetryAt: 1 },
        },
        { sort: { createdAt: 1 }, new: true }
      );

      if (!submission) return;

      claimedJob = true;
      heartbeat = this.startHeartbeat(submission._id, leaseToken);

      console.log(
        `[Screening Queue] Starting screening for submission: ${submission._id} (${submission.projectTitle}) — attempt ${submission.screeningAttempts}/${this.maxAttempts}`
      );

      const fileUrl = submission.fileUrl;
      let text = "";

      if (fileUrl && typeof fileUrl === "string") {
        let fileBuffer;
        if (fileUrl.startsWith("http://") || fileUrl.startsWith("https://")) {
          console.log(
            `[Screening Queue] Downloading remote deliverable from: ${fileUrl}`
          );
          const response = await axios.get(fileUrl, {
            responseType: "arraybuffer",
          });
          fileBuffer = Buffer.from(response.data);
        } else {
          fileBuffer = await readLocalUpload(fileUrl);
        }

        if (heartbeat.hasLostLease()) {
          throw new Error("Screening lease was lost before text extraction completed.");
        }
        console.log(
          `[Screening Queue] Extracting text from: ${submission.fileName}`
        );
        const extraction = await this.extractText(
          fileBuffer,
          submission.fileName
        );

        if (!extraction || extraction.success !== true) {
          throw new Error(
            extraction?.error || "Document text extraction failed."
          );
        }

        text = typeof extraction.text === "string" ? extraction.text : "";
      } else {
        text = [submission.projectTitle, submission.projectDescription]
          .filter((part) => typeof part === "string" && part.trim())
          .join("\n\n");
      }

      if (!text.trim()) {
        throw new Error(
          fileUrl
            ? "Document contains no meaningful extractable text."
            : "Submission deliverable URL is missing."
        );
      }

      let trackName = "General";
      if (submission.track) {
        const track = await Track.findById(submission.track);
        if (track) trackName = track.name;
      }

      if (heartbeat.hasLostLease()) {
        throw new Error("Screening lease was lost before AI evaluation started.");
      }

      console.log("[Screening Queue] Calling OpenRouter for evaluation...");
      submission.extractedText = text;
      const evaluation = await aiService.evaluateSubmission(
        submission,
        trackName
      );

      if (heartbeat.hasLostLease()) {
        throw new Error("Screening lease was lost before results could be saved.");
      }

      const nextScreeningHistory = buildNextScreeningHistory(submission);
      const nextAiAnalysis = {
        ...(evaluation.aiAnalysis || {}),
        ...(evaluation.rubricSnapshot && !evaluation.aiAnalysis?.rubricSnapshot
          ? { rubricSnapshot: evaluation.rubricSnapshot }
          : {}),
        screeningHistory: nextScreeningHistory,
      };

      const resultUpdate = {
        $set: {
          extractedText: text,
          aiScore: evaluation.score,
          aiFeedback: evaluation.feedback,
          aiDomains: evaluation.domains,
          aiAnalysis: nextAiAnalysis,
          aiProcessedAt: new Date(),
          status: "screened",
          screeningStatus: "completed",
          screeningLastError: null,
          screeningFailedAt: null,
          ...(submission.shortlistStatus === "shortlisted"
            ? { shortlistStatus: "pending" }
            : {}),
        },
        $unset: {
          screeningClaimedAt: 1,
          screeningLeaseToken: 1,
          screeningRetryAt: 1,
        },
      };

      const saved = await Submission.findOneAndUpdate(
        {
          _id: submission._id,
          status: "screening",
          screeningStatus: "processing",
          screeningLeaseToken: leaseToken,
        },
        resultUpdate,
        { new: true }
      );

      if (!saved) {
        console.warn(
          `[Screening Queue] Discarded stale result for submission ${submission._id}; its lease is no longer owned by this worker.`
        );
        return;
      }
      console.log(
        `[Screening Queue] Successfully screened submission: ${submission.projectTitle} (Score: ${evaluation.score})`
      );
    } catch (err) {
      console.error("[Screening Queue] Failed to screen submission:", err);

      if (submission && leaseToken) {
        try {
          const attempts = Number(submission.screeningAttempts) || 1;
          const terminalFailure = attempts >= this.maxAttempts;
          const errorMessage = String(err?.message || "Unknown screening error").slice(
            0,
            1000
          );
          const retryDelay =
            this.retryBaseDelayMs * 2 ** Math.max(0, attempts - 1);
          const retryAt = new Date(Date.now() + retryDelay);

          const failureUpdate = {
            $set: {
              status: terminalFailure ? "submitted" : "screening_pending",
              screeningStatus: terminalFailure ? "failed" : "queued",
              screeningLastError: errorMessage,
              screeningFailedAt: terminalFailure ? new Date() : null,
              screeningRetryAt: terminalFailure ? null : retryAt,
              shortlistStatus: "pending",
              aiFeedback: terminalFailure
                ? `AI Screening Failed after ${attempts} attempts: ${errorMessage}`
                : `AI screening attempt ${attempts}/${this.maxAttempts} failed. A retry is scheduled: ${errorMessage}`,
            },
            $unset: {
              screeningClaimedAt: 1,
              screeningLeaseToken: 1,
            },
          };

          const failed = await Submission.findOneAndUpdate(
            {
              _id: submission._id,
              status: "screening",
              screeningStatus: "processing",
              screeningLeaseToken: leaseToken,
            },
            failureUpdate,
            { new: true }
          );

          if (!failed) {
            console.warn(
              `[Screening Queue] Did not change submission ${submission._id}; this worker no longer owns its lease.`
            );
          }
        } catch (saveErr) {
          console.error(
            "[Screening Queue] Error saving screening recovery state:",
            saveErr
          );
        }
      }
    } finally {
      if (heartbeat) heartbeat.stop();
      this.isProcessing = false;

      // Drain the queue after a job. When no job is available, rely on the
      // periodic scanner instead of scheduling an endless setImmediate loop.
      if (claimedJob && this.autoDrain) {
        setImmediate(() => this.processNext());
      }
    }
  }
}

const queueInstance = new ScreeningQueue();

module.exports = queueInstance;
module.exports.ScreeningQueue = ScreeningQueue;
