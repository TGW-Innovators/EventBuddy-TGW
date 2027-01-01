const crypto = require("crypto");
const axios = require("axios");
const Submission = require("../models/Submission");
const Track = require("../models/Track");
const { extractText } = require("./textExtractor");
const aiService = require("./aiService");
const { readLocalUpload } = require("./localStoragePaths");
const openRouterClient = require("./openRouterClient");
const { buildNextScreeningHistory } = require("./screeningHistory");
const { resolveEvaluationRubric } = require("./rubricResolver");

const DEFAULT_LEASE_DURATION_MS = 10 * 60 * 1000;
const DEFAULT_SCAN_INTERVAL_MS = 30 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 30 * 1000;
const DEFAULT_MAX_RETRY_DELAY_MS = 10 * 60 * 1000;
const RETRY_JITTER_RATIO = 0.2;
const DEFAULT_RUBRIC_VERSION = "v1";
const ACTIVE_SCREENING_STATUSES = ["queued", "processing", "completed"];

const positiveInteger = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

function buildScreeningIdempotencyKey(submissionId, roundId, rubricVersion) {
  return `${String(submissionId)}:${roundId ? String(roundId) : "event"}:${String(
    rubricVersion || DEFAULT_RUBRIC_VERSION
  )}`;
}

function computeRubricVersion(evaluationCriteria) {
  const criteria = Array.isArray(evaluationCriteria) ? evaluationCriteria : [];
  const normalized = criteria
    .filter((criterion) => criterion && typeof criterion === "object")
    .map((criterion) => ({
      name: criterion.name ?? "",
      weight: criterion.weight ?? null,
      description: criterion.description ?? "",
    }));

  if (normalized.length === 0) return DEFAULT_RUBRIC_VERSION;

  return crypto
    .createHash("sha256")
    .update(JSON.stringify(normalized))
    .digest("hex")
    .slice(0, 12);
}

class ScreeningQueue {
  constructor(options = {}) {
    this.isProcessing = false;
    this.extractText = options.extractText || extractText;
    this.autoDrain = options.autoDrain ?? true;
    this.leaseDurationMs = positiveInteger(
      options.leaseDurationMs ?? process.env.AI_SCREENING_LEASE_MS,
      DEFAULT_LEASE_DURATION_MS
    );
    this.scanIntervalMs = positiveInteger(
      options.scanIntervalMs ?? process.env.AI_SCREENING_SCAN_INTERVAL_MS,
      DEFAULT_SCAN_INTERVAL_MS
    );
    this.maxAttempts = positiveInteger(
      options.maxAttempts ?? process.env.AI_SCREENING_MAX_ATTEMPTS,
      DEFAULT_MAX_ATTEMPTS
    );
    this.retryBaseDelayMs = positiveInteger(
      options.retryBaseDelayMs ?? process.env.AI_SCREENING_RETRY_BASE_DELAY_MS,
      DEFAULT_RETRY_BASE_DELAY_MS
    );
    this.maxRetryDelayMs = positiveInteger(
      options.maxRetryDelayMs ?? process.env.AI_SCREENING_MAX_RETRY_DELAY_MS,
      DEFAULT_MAX_RETRY_DELAY_MS
    );
    this.randomFn =
      typeof options.randomFn === "function" ? options.randomFn : Math.random;
    this.circuitBreaker = options.circuitBreaker || null;
    this.heartbeatIntervalMs = positiveInteger(
      options.heartbeatIntervalMs,
      Math.max(1000, Math.floor(this.leaseDurationMs / 3))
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
   * True when the shared OpenRouter circuit breaker (or an injected breaker)
   * is currently blocking requests. Read-only: it never consumes the
   * half-open probe slot.
   */
  isUpstreamCircuitOpen() {
    const breaker = this.circuitBreaker;
    if (breaker) {
      if (typeof breaker.isCircuitOpen === "function") {
        return Boolean(breaker.isCircuitOpen());
      }
      if (typeof breaker.isBlocking === "function") {
        return Boolean(breaker.isBlocking());
      }
      if (typeof breaker.isOpen === "function") {
        return Boolean(breaker.isOpen());
      }
    }

    return (
      typeof openRouterClient.isCircuitOpen === "function" &&
      Boolean(openRouterClient.isCircuitOpen())
    );
  }

  /**
   * Exponential backoff with bounded ±20% jitter, capped at maxRetryDelayMs.
   */
  computeRetryDelayMs(attempts) {
    const attemptNumber = positiveInteger(attempts, 1);
    const exponentialDelay =
      this.retryBaseDelayMs * 2 ** Math.max(0, attemptNumber - 1);
    const rawRandom = Number(this.randomFn());
    const random = Number.isFinite(rawRandom)
      ? Math.min(1, Math.max(0, rawRandom))
      : 0.5;
    const jitterFactor = 1 + RETRY_JITTER_RATIO * (2 * random - 1);
    const jitteredDelay = Math.round(exponentialDelay * jitterFactor);

    return Math.max(1, Math.min(this.maxRetryDelayMs, jitteredDelay));
  }

  /**
   * Resolves the real round and effective rubric version for an idempotency key.
   * Uses the same round > event > default precedence as aiService via
   * resolveEvaluationRubric(). Database lookup errors propagate instead of
   * silently falling back to defaults. Returns null when the submission does
   * not exist and no explicit rubricVersion override was supplied.
   */
  async resolveIdempotencyContext(submissionId, options = {}) {
    let roundId =
      options.roundId !== undefined &&
      options.roundId !== null &&
      options.roundId !== ""
        ? String(options.roundId._id || options.roundId)
        : null;
    let rubricVersion =
      options.rubricVersion !== undefined &&
      options.rubricVersion !== null &&
      String(options.rubricVersion).trim() !== ""
        ? String(options.rubricVersion).trim()
        : null;
    const explicitCriteria = Array.isArray(options.evaluationCriteria)
      ? options.evaluationCriteria
      : null;
    const explicitEvent = options.event || null;
    const explicitRound = options.round || null;
    let submission = null;

    if (roundId === null || rubricVersion === null) {
      // Do not swallow DB errors: a failed lookup must fail enqueue rather
      // than produce an incorrect fallback idempotency key.
      submission = await Submission.findById(submissionId).select("round event");
      if (!submission) {
        return null;
      }
    }

    if (roundId === null) {
      const round = submission?.round;
      roundId = round ? String(round._id || round) : null;
    }

    if (rubricVersion === null) {
      const eventRef = explicitEvent || submission?.event || null;
      const eventId =
        eventRef && typeof eventRef === "object"
          ? eventRef._id || eventRef
          : eventRef;
      const effectiveEvent =
        explicitCriteria !== null && eventId
          ? { _id: eventId, evaluationCriteria: explicitCriteria }
          : eventRef;
      const effectiveRound = explicitRound || roundId || null;

      // Uses the same resolver as aiService so round-specific rubric changes
      // produce a new version and allow legitimate re-screens.
      const resolvedRubric = await resolveEvaluationRubric({
        event: effectiveEvent,
        round: effectiveRound,
      });
      rubricVersion = resolvedRubric.version;
    }

    return {
      roundId: roundId || "event",
      rubricVersion,
    };
  }

  /**
   * Adds a submission to the queue with idempotency-key deduplication.
   * Do not reset a record currently owned by a worker; stale "screening"
   * records are recovered by the lease scanner.
   */
  async enqueue(submissionId, options = {}) {
    console.log(`[Screening Queue] Enqueuing submission ${submissionId}`);

    let idempotencyKey = null;
    let rubricVersion = null;

    try {
      const context = await this.resolveIdempotencyContext(submissionId, options);
      if (!context) {
        return {
          enqueued: false,
          deduplicated: false,
          reason: "not_found",
        };
      }
      rubricVersion = context.rubricVersion;
      idempotencyKey = buildScreeningIdempotencyKey(
        submissionId,
        context.roundId,
        rubricVersion
      );
      const force = options.force === true;

      const filter = { _id: submissionId, status: { $ne: "screening" } };
      if (!force) {
        // Atomic dedup: skip the reset when the same key is already queued,
        // processing, or completed.
        filter.$or = [
          { screeningIdempotencyKey: { $ne: idempotencyKey } },
          { screeningStatus: { $nin: ACTIVE_SCREENING_STATUSES } },
        ];
      }

      const updated = await Submission.findOneAndUpdate(
        filter,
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
            screeningIdempotencyKey: idempotencyKey,
            screeningRubricVersion: rubricVersion,
            screeningDeadLetter: false,
            screeningDeadLetterAt: null,
            screeningDeadLetterReason: null,
            screeningDeadLetterMeta: null,
          },
        },
        { new: true }
      );

      if (!updated) {
        const existing = await Submission.findById(submissionId).select(
          "status screeningStatus screeningIdempotencyKey"
        );

        const isDuplicate =
          !force &&
          existing &&
          existing.screeningIdempotencyKey === idempotencyKey &&
          ACTIVE_SCREENING_STATUSES.includes(existing.screeningStatus);

        if (isDuplicate) {
          return {
            enqueued: false,
            deduplicated: true,
            idempotencyKey,
            rubricVersion,
          };
        }

        return {
          enqueued: false,
          deduplicated: false,
          reason: existing
            ? existing.status === "screening"
              ? "active_screening"
              : "not_enqueued"
            : "not_found",
          idempotencyKey,
          rubricVersion,
        };
      }

      this.processNext();
      return {
        enqueued: true,
        deduplicated: false,
        idempotencyKey,
        rubricVersion,
      };
    } catch (err) {
      console.error("[Screening Queue] Error enqueuing submission:", err);
      return {
        enqueued: false,
        deduplicated: false,
        error: err?.message || String(err),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(rubricVersion ? { rubricVersion } : {}),
      };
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
      const leaseExpiredError = `Screening worker lease expired after ${this.maxAttempts} attempts. An organizer can retry screening from the event dashboard.`;

      // A worker that died on its final allowed attempt must not leave the
      // record in "screening" forever. Keep a durable, organizer-actionable
      // dead-letter marker while returning the workflow status to "submitted".
      // The pipeline update lets each document keep its own attempts count and
      // idempotency key in the DLQ diagnostics.
      await Submission.updateMany(
        {
          status: "screening",
          screeningAttempts: { $gte: this.maxAttempts },
          $or: [
            { screeningClaimedAt: { $lte: staleBefore } },
            { screeningClaimedAt: null },
          ],
        },
        [
          {
            $set: {
              status: "submitted",
              screeningStatus: "failed",
              screeningFailedAt: now,
              screeningRetryAt: null,
              screeningDeadLetter: true,
              screeningDeadLetterAt: now,
              screeningDeadLetterReason: leaseExpiredError,
              screeningDeadLetterMeta: {
                attempts: "$screeningAttempts",
                lastErrorCode: "LEASE_EXPIRED",
                lastErrorStatus: null,
                failedAt: now,
                idempotencyKey: "$screeningIdempotencyKey",
              },
              screeningLastError: leaseExpiredError,
              aiFeedback: `AI screening stopped after ${this.maxAttempts} worker attempts. An organizer can retry screening from the event dashboard.`,
            },
          },
          {
            $unset: ["screeningClaimedAt", "screeningLeaseToken"],
          },
        ],
        { updatePipeline: true }
      );

      // During an upstream outage, leave due jobs queued instead of burning
      // their retry budget. The scanner picks them up again after cooldown.
      if (this.isUpstreamCircuitOpen()) {
        console.log(
          "[Screening Queue] OpenRouter circuit breaker is open; skipping job claim until cooldown expires."
        );
        return;
      }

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
          const now = new Date();
          const errorMessage = String(err?.message || "Unknown screening error").slice(
            0,
            1000
          );
          const rawStatus = err?.statusCode ?? err?.status ?? err?.response?.status;
          const parsedStatus = Number(rawStatus);
          const lastErrorStatus =
            rawStatus !== undefined &&
            rawStatus !== null &&
            rawStatus !== "" &&
            Number.isFinite(parsedStatus)
              ? parsedStatus
              : null;
          const lastErrorCode =
            err?.code !== undefined &&
            err?.code !== null &&
            String(err.code) !== ""
              ? String(err.code).slice(0, 100)
              : null;
          const idempotencyKey = submission.screeningIdempotencyKey || null;
          const retryDelay = this.computeRetryDelayMs(attempts);
          const retryAt = new Date(now.getTime() + retryDelay);

          const failureUpdate = {
            $set: {
              status: terminalFailure ? "submitted" : "screening_pending",
              screeningStatus: terminalFailure ? "failed" : "queued",
              screeningLastError: errorMessage,
              screeningFailedAt: terminalFailure ? now : null,
              screeningRetryAt: terminalFailure ? null : retryAt,
              screeningDeadLetter: terminalFailure,
              screeningDeadLetterAt: terminalFailure ? now : null,
              screeningDeadLetterReason: terminalFailure ? errorMessage : null,
              screeningDeadLetterMeta: terminalFailure
                ? {
                    attempts,
                    lastErrorCode,
                    lastErrorStatus,
                    failedAt: now,
                    idempotencyKey,
                  }
                : null,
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
module.exports.buildScreeningIdempotencyKey = buildScreeningIdempotencyKey;
module.exports.computeRubricVersion = computeRubricVersion;
