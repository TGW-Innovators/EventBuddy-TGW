# EventBuddy Environment Configuration Guide

This document provides a comprehensive reference for all environment variables used across the EventBuddy platform (Backend and Frontend).

---

## 1. Security Principles

1. **Never commit actual `.env` files**: All local environment configuration files (`.env`, `.env.local`, `.env.*.local`) are ignored by Git. Only tracked `.env.example` templates should be committed.
2. **Server-Side Secrets vs. Frontend Variables**:
   - Variables prefixed with `VITE_` are bundled into client-side JavaScript and are publicly readable in users' browsers.
   - **NEVER** expose database URIs, JWT secrets, email API keys, cloud storage secret keys, or OAuth client secrets in `VITE_*` variables.
3. **Fail-Safe Startup**: Missing required production variables (`JWT_SECRET`, MongoDB URI) will halt the server process on boot with a descriptive error instead of silently running in an insecure state.

---

## 2. Backend Environment Variables (`backend/.env`)

| Variable Name | Purpose | Required / Optional | Default Value | Used By | Configuration Notes |
|---|---|---|---|---|---|
| `NODE_ENV` | Sets execution environment mode | Optional | `development` | Server, Error Handler, Rate Limiter | Values: `development`, `production`, `test`. In production, strict rate limiting and sanitized errors are enforced. |
| `PORT` | HTTP port on which Express listens | Optional | `5000` | `server.js` | Must be an integer between 1024 and 65535. |
| `MONGO_URI` | MongoDB connection string | **Required** | `mongodb://127.0.0.1:27017/EventBuddy?replicaSet=rs0` | `server.js`, Mongoose | Primary URI. Connects to MongoDB Atlas or a local replica set. Registration seat reservations and waitlist promotions use transactions; a standalone local MongoDB server is not sufficient. |
| `MONGODB_URI` | Legacy alias for MongoDB connection | Optional | (Fallback to `MONGO_URI`) | `server.js` | Supported for backwards compatibility with existing deployment environments. |
| `TEST_MONGO_URI` | Replica-set MongoDB URI for integration tests | Optional (Tests) | `mongodb://127.0.0.1:27017/?replicaSet=rs0` | `backend/tests/registrations.test.js` | Required to run transaction-backed registration concurrency tests. |
| `REDIS_URL` | Shared Redis connection for the Socket.IO adapter | Optional; required for multi-instance real-time synchronization | *None* | `socket/index.js`, `server.js` | Use the same private Redis endpoint on every backend replica. Use `rediss://` for TLS. Without it, Socket.IO uses its in-memory single-process adapter. |
| `CLIENT_URL` | Frontend origin URL for CORS & redirects | Optional | `http://localhost:5173` | CORS, Socket.IO, Auth, Emails | Used for CORS origin validation, email verification links, and OAuth post-login redirects. |
| `FRONTEND_URL` | Legacy alias for `CLIENT_URL` | Optional | (Fallback to `CLIENT_URL`) | Email templates, Auth redirects | Supported for backwards compatibility. |
| `BACKEND_URL` | Public URL of backend server | Optional | `http://localhost:5000` | OAuth callbacks, static assets | Used when generating public URLs for server-hosted assets or callbacks. |
| `JWT_SECRET` | Secret key for signing and verifying JSON Web Tokens | **Required in production** | *None* | `auth.js`, `User.js`, `middlewares/auth.js` | Must be a strong, cryptographically random string (32+ characters). Required for production boot. |
| `JWT_EXPIRES_IN` | Token validity duration | Optional | `7d` | `User.js` | Expressed in zeit/ms format (e.g., `1d`, `7d`, `30d`). |
| `EMAIL_SERVICE` | Active transactional email provider | Optional | `smtp` | `utils/emailService.js` | Options: `smtp`, `sendgrid`, `resend`. |
| `ANNOUNCEMENT_EMAIL_CONCURRENCY` | Maximum concurrent provider requests for immediate announcement email broadcasts | Optional | `5` | `utils/announcementEmailSender.js` | Positive integer clamped to `1..50`; missing or non-numeric values fall back to `5`. Bounds the immediate announcement fan-out only; `ScheduledEmail` campaigns use their own dispatcher. |
| `ANNOUNCEMENT_EMAIL_LEASE_MS` | Lease duration in milliseconds for an active announcement email delivery worker | Optional | `300000` (5 min) | `utils/announcementEmailSender.js` | Expired `sending` leases are atomically reclaimed by the recovery worker without re-sending already settled recipients. |
| `ANNOUNCEMENT_EMAIL_SCAN_INTERVAL_MS` | Interval in milliseconds between recovery scans for queued/stale announcement email jobs | Optional | `30000` (30 sec) | `utils/announcementEmailSender.js` | Controls periodic scanning after server restart. |
| `EMAIL_FROM` | Sender address in outbound emails | Optional | `noreply@eventbuddy.com` | `utils/emailService.js` | Should match a verified sender domain in your email provider. |
| `EMAIL_API_KEY` | API Key for SendGrid or Resend | Optional (Required if SendGrid/Resend) | *None* | `utils/emailService.js` | Used when `EMAIL_SERVICE` is `sendgrid` or `resend`. |
| `RESEND_API_KEY` | Backwards-compatible alias for Resend | Optional | *None* | `utils/emailService.js` | Automatically sets provider to Resend if configured. |
| `SMTP_HOST` | SMTP server hostname | Optional (Required if SMTP) | `smtp.gmail.com` | `utils/emailService.js` | Used for standard SMTP mail delivery. |
| `SMTP_PORT` | SMTP server port | Optional | `587` | `utils/emailService.js` | Standard ports: `587` (TLS) or `465` (SSL). |
| `SMTP_USER` | SMTP authentication username | Optional | *None* | `utils/emailService.js` | Email address or username for SMTP server. |
| `SMTP_PASS` | SMTP authentication password | Optional | *None* | `utils/emailService.js` | Password or app-specific password (e.g., Google App Password). |
| `OPENROUTER_API_KEY` | API key for OpenRouter AI API | Optional in dev (Required for AI) | *None* | `utils/openRouterClient.js`, AI Service | Powers automated event idea generation, blueprint suggestions, and project screening. |
| `SITE_URL` | Site URL for OpenRouter ranking headers | Optional | `http://localhost:5173` | `utils/openRouterClient.js` | Passed as `HTTP-Referer` to OpenRouter API. |
| `OPENROUTER_CIRCUIT_FAILURE_THRESHOLD` | Consecutive transient OpenRouter failures before the circuit breaker opens | Optional | `5` | `utils/openRouterClient.js` | Positive integer. Only HTTP 429, HTTP >= 500, and timeout/connection errors count; 402 and other 4xx responses do not trip the breaker. |
| `OPENROUTER_CIRCUIT_COOLDOWN_MS` | Time the OpenRouter circuit breaker stays open before allowing a half-open probe, in milliseconds | Optional | `60000` (60 seconds) | `utils/openRouterClient.js` | Positive integer (milliseconds). A successful probe closes the breaker; a failed probe re-opens it for another cooldown. |
| `AI_MAX_TOKENS` | Global token generation cap | Optional | `2048` | `utils/aiConfig.js` | Limits maximum tokens consumed per AI completion request. |
| `AI_SHORTLIST_BATCH_SIZE`| Batch size for automated submission evaluation | Optional | `5` | `utils/aiService.js` | Controls how many submissions are evaluated in parallel batches. |
| `AI_SCREENING_LEASE_MS` | Duration of an AI screening worker lease, in milliseconds | Optional | `600000` (10 minutes) | `utils/screeningQueue.js` | Must be a positive integer (milliseconds). A claimed job stays owned while its worker refreshes the lease; the worker refreshes it every one third of the lease (at least every `1000` ms). If the lease is not refreshed before it expires, another scan may reclaim the job. See [AI Screening Worker Controls](#ai-screening-worker-controls). |
| `AI_SCREENING_SCAN_INTERVAL_MS` | Interval between periodic screening queue scans, in milliseconds | Optional | `30000` (30 seconds) | `utils/screeningQueue.js` | Must be a positive integer (milliseconds). Each backend instance runs a one-time startup scan 5 seconds after the queue loads, then scans at this interval for due queued jobs and expired leases. The worker does not start automatically when `NODE_ENV=test`. |
| `AI_SCREENING_MAX_ATTEMPTS` | Maximum number of worker claims for one screening job | Optional | `3` | `utils/screeningQueue.js` | Must be a positive integer (count of claims, not milliseconds). Each claim, including a reclaim after an expired lease, increments the attempt counter. Once this limit is reached, a failed or expired job is marked `failed` for organizer review instead of being retried. |
| `AI_SCREENING_RETRY_BASE_DELAY_MS` | Base delay before a failed screening job is retried, in milliseconds | Optional | `30000` (30 seconds) | `utils/screeningQueue.js` | Must be a positive integer (milliseconds). The delay grows exponentially with the attempt number, `base × 2^(attempt − 1)`, with ±20% random jitter and is capped by `AI_SCREENING_MAX_RETRY_DELAY_MS`. With the default, a failure on attempt 1 is retried after roughly 24–36 seconds and a failure on attempt 2 after roughly 48–72 seconds. |
| `AI_SCREENING_MAX_RETRY_DELAY_MS` | Upper bound for a screening retry delay, in milliseconds | Optional | `600000` (10 minutes) | `utils/screeningQueue.js` | Must be a positive integer (milliseconds). Caps the jittered exponential backoff. |
| `STORAGE_PROVIDER` | Selects the file storage backend for banner and submission uploads | Optional | `cloudinary` | `utils/storageService.js` | Allowed values: `cloudinary` or `local` (trimmed and case-insensitive). `local` is permitted only when `NODE_ENV` is explicitly `development` or `test`; any other `NODE_ENV`, including `production` or an unset value, makes startup fail. Any other value is rejected as unsupported. See [File Storage Provider Selection](#file-storage-provider-selection). |
| `CLOUDINARY_CLOUD_NAME`| Cloudinary Cloud Name | Optional in dev/test (Required in production) | *None* | `utils/storageService.js` | Target cloud account for event banner and document uploads. |
| `CLOUDINARY_API_KEY` | Cloudinary API Key | Optional in dev/test (Required in production) | *None* | `utils/storageService.js` | Public API credential. |
| `CLOUDINARY_API_SECRET`| Cloudinary API Secret | Optional in dev/test (Required in production) | *None* | `utils/storageService.js` | Private API credential. Server-side only. |
| `OAUTH_CALLBACK_BASE_URL`| Base URL for OAuth redirect callbacks | Optional | `http://localhost:5000` | `utils/passport.js` | Used to build `/api/auth/{provider}/callback`. |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 Client ID | Optional | *None* | `utils/passport.js` | Obtained from Google Cloud Console. |
| `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 Client Secret | Optional | *None* | `utils/passport.js` | Obtained from Google Cloud Console. |
| `FACEBOOK_APP_ID` | Facebook OAuth App ID | Optional | *None* | `utils/passport.js` | Obtained from Meta Developers Console. |
| `FACEBOOK_APP_SECRET` | Facebook OAuth App Secret | Optional | *None* | `utils/passport.js` | Obtained from Meta Developers Console. |
| `SMS_ENABLED` | Toggle mobile OTP requirement | Optional | `false` | `routes/auth.js` | When `false`, mobile OTP is bypassed or logged to server console for local testing. |

### Announcement Email Concurrency

Immediate announcement broadcasts (`POST /api/announcements/event/:eventId` with `sendEmail: true`) are delivered asynchronously by a bounded-concurrency sender in `backend/utils/announcementEmailSender.js`. `ANNOUNCEMENT_EMAIL_CONCURRENCY` caps how many provider mail calls run at once (default `5`, clamped to the safe range `1..50`). Announcement delivery state is stored on the `Announcement` document under `emailDelivery` and can be checked via `GET /api/announcements/:announcementId/email-delivery`. This immediate fan-out path is separate from `ScheduledEmail` campaign dispatch.

### File Storage Provider Selection

`STORAGE_PROVIDER` is read by `backend/utils/storageService.js` when the storage module is first loaded (through the event, submission, and event-deletion routes). The value is trimmed and compared case-insensitively.

| `STORAGE_PROVIDER` | `NODE_ENV` | Result |
|---|---|---|
| Omitted or empty | Any | Cloudinary is used (the default). |
| `cloudinary` | `development`, `test`, or unset | Cloudinary is used. Missing Cloudinary credentials do not stop startup, but uploads fail until they are configured. |
| `cloudinary` (or omitted) | `production` | Cloudinary is used. If any of `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, or `CLOUDINARY_API_SECRET` is missing, startup fails with `Cloudinary is required in production; missing: ...`. |
| `local` | `development` or `test` | Local storage is used. Files are written under `backend/uploads/`, returned as `/uploads/...` paths, and served by the Express static route. No Cloudinary credentials are needed. |
| `local` | `production`, unset, or any other value | Startup fails with `Local file storage is only permitted when NODE_ENV is explicitly set to 'development' or 'test'.` Local storage is never a fallback for missing Cloudinary credentials. |
| Any other value | Any | Startup fails with `Unsupported STORAGE_PROVIDER "...". Use "cloudinary" or "local".` |

**Production requirement:** production deployments must use Cloudinary. Leave `STORAGE_PROVIDER` unset or set it to `cloudinary`, and configure all three Cloudinary credentials. Do not copy `STORAGE_PROVIDER=local` from `backend/.env.example` into a production environment; that template value is intended for local development. Local files live on the backend instance's filesystem, which is not durable across redeploys and is not shared between replicas (see [DEPLOYMENT.md](./DEPLOYMENT.md)).

### AI Screening Worker Controls

The AI screening queue (`backend/utils/screeningQueue.js`) stores job state in MongoDB submission fields, so queued work survives restarts. The five `AI_SCREENING_*` variables tune how workers claim, recover, and retry those jobs. Each is parsed with `Number.parseInt`; if the value is missing, not numeric, zero, or negative, the default is used. No upper bound is enforced, so choose sensible values.

- **Lease (`AI_SCREENING_LEASE_MS`)**: when a worker claims a job, it records a claim timestamp and a unique lease token. While it works, a heartbeat refreshes the claim timestamp every `max(1000, floor(lease / 3))` milliseconds, so a healthy worker keeps its lease alive. A job in `screening` whose claim timestamp is older than the lease (or missing) is treated as abandoned, for example after a crash.
- **Scan interval (`AI_SCREENING_SCAN_INTERVAL_MS`)**: every backend instance scans once 5 seconds after the queue loads and then every scan interval. Each scan first marks abandoned jobs that have already used all `AI_SCREENING_MAX_ATTEMPTS` claims as `failed`, then atomically claims one due job: a queued job whose retry time has arrived, or an abandoned `screening` job whose lease has expired. After finishing a job, the worker immediately looks for the next one. A shorter scan interval recovers abandoned jobs sooner but queries MongoDB more often. Because recovery waits for the lease to expire and then for the next scan, an abandoned job is picked up within roughly one lease plus one scan interval.
- **Attempt limit (`AI_SCREENING_MAX_ATTEMPTS`)**: every claim increments the job's attempt counter, including reclaims after an expired lease. Jobs that have reached the limit are not claimed again.
- **Retry delay (`AI_SCREENING_RETRY_BASE_DELAY_MS`, `AI_SCREENING_MAX_RETRY_DELAY_MS`)**: when screening throws an error and the attempt limit has not been reached, the job returns to the queue with a retry time of `now + min(max, base × 2^(attempt − 1) × jitter)`, where `jitter` is a random factor between 0.8 and 1.2 (±20%). With the defaults, the retry after attempt 1 waits roughly 24–36 seconds and the retry after attempt 2 roughly 48–72 seconds. When the failing attempt reaches the limit, the job is marked `failed`, the submission returns to `submitted`, and dead-letter metadata (`screeningDeadLetter`, `screeningDeadLetterAt`, `screeningDeadLetterReason`, `screeningDeadLetterMeta`) is recorded so an organizer can inspect and replay it through the screening DLQ endpoints. The same dead-letter state is recorded when an abandoned final attempt's lease expires.
- **Circuit breaker (`OPENROUTER_CIRCUIT_FAILURE_THRESHOLD`, `OPENROUTER_CIRCUIT_COOLDOWN_MS`)**: consecutive transient OpenRouter failures (HTTP 429, HTTP >= 500, or timeouts) open the breaker for the cooldown window. While it is open, `processNext()` skips claiming new jobs so queued retries do not consume attempts; in the half-open state a single probe request is allowed to test recovery. Duplicate `enqueue()` calls for the same submission, round, and rubric version are deduplicated unless `force: true` is supplied.

Keep the lease long enough for normal text extraction and AI evaluation, so that slow but healthy jobs are not reclaimed. These settings apply in development and production alike; in `NODE_ENV=test` the queue does not start its timers automatically.

---

## 3. Frontend Environment Variables (`frontend/.env`)

| Variable Name | Purpose | Required / Optional | Default Value | Used By | Notes |
|---|---|---|---|---|---|
| `VITE_BACKEND_URL` | URL to the backend API and Socket.IO server | Optional | `http://localhost:5000` | `services/socket.js` | Used by the Socket.IO client. In local dev, Vite's proxy automatically routes `/api` to the backend. |

---

## 4. Setup Walkthrough

### Local Development Setup

> **MongoDB replica set required:** Registration and waitlist capacity updates use transactions so seat counters and registration statuses commit atomically. MongoDB Atlas is ready for this. For local MongoDB, start `mongod` with `--replSet rs0`, then run `mongosh "mongodb://127.0.0.1:27017" --eval "rs.initiate()"` once. Use `mongodb://127.0.0.1:27017/EventBuddy?replicaSet=rs0` as `MONGO_URI`.

1. **Backend**:
   ```bash
   cd backend
   cp .env.example .env
   ```
   For local development and testing, event registration capacity enforcement uses MongoDB multi-document transactions, which require a **replica-set or sharded MongoDB deployment** (standalone `mongod` instances do not support transactions).
   - **Production**: Use MongoDB Atlas or a managed/self-hosted replica set.
   - **Local Development**: Start `mongod` with `--replSet rs0` and run `rs.initiate()` once in `mongosh`, then set `MONGO_URI=mongodb://127.0.0.1:27017/EventBuddy?replicaSet=rs0`.
   - **Integration Tests**: Set `TEST_MONGO_URI=mongodb://127.0.0.1:27017/?replicaSet=rs0` before running `npm test` in `backend/` to execute the transaction-backed registration tests.
   To test email flows, fill in `SMTP_USER` and `SMTP_PASS` (or provide `EMAIL_API_KEY`).

2. **Frontend**:
   ```bash
   cd frontend
   cp .env.example .env
   ```
   The default `VITE_BACKEND_URL=http://localhost:5000` connects to the local backend.

### Multi-instance real-time deployment

1. Provision a private Redis 7.4+ service and set the same `REDIS_URL` on every backend replica. Use TLS (`rediss://`) and Redis ACL credentials where supported; never expose Redis to the public internet or place its credentials in frontend variables.
2. When `REDIS_URL` is configured, the backend waits for both Redis Pub/Sub connections before listening. A Redis connection failure therefore prevents that replica from starting with a partially configured adapter.
3. Keep the Redis endpoint and adapter channel namespace consistent across replicas. Room broadcasts, user-room lookups, and access-revocation operations are shared by the Socket.IO Redis adapter.
4. Configure sticky sessions at the load balancer when clients use HTTP long-polling, or configure WebSocket-only transport consistently. The Redis adapter does not replace Engine.IO session affinity.
5. Omitting `REDIS_URL` is supported for single-instance local development. In production without it, the server logs a warning and real-time operations remain local to that process.
6. The adapter uses Redis Pub/Sub; messages can be lost while Redis connectivity is unavailable. Monitor Redis connectivity and only rely on cross-instance guarantees while the shared adapter is healthy.
