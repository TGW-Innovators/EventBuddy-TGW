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
| `EMAIL_FROM` | Sender address in outbound emails | Optional | `noreply@eventbuddy.com` | `utils/emailService.js` | Should match a verified sender domain in your email provider. |
| `EMAIL_API_KEY` | API Key for SendGrid or Resend | Optional (Required if SendGrid/Resend) | *None* | `utils/emailService.js` | Used when `EMAIL_SERVICE` is `sendgrid` or `resend`. |
| `RESEND_API_KEY` | Backwards-compatible alias for Resend | Optional | *None* | `utils/emailService.js` | Automatically sets provider to Resend if configured. |
| `SMTP_HOST` | SMTP server hostname | Optional (Required if SMTP) | `smtp.gmail.com` | `utils/emailService.js` | Used for standard SMTP mail delivery. |
| `SMTP_PORT` | SMTP server port | Optional | `587` | `utils/emailService.js` | Standard ports: `587` (TLS) or `465` (SSL). |
| `SMTP_USER` | SMTP authentication username | Optional | *None* | `utils/emailService.js` | Email address or username for SMTP server. |
| `SMTP_PASS` | SMTP authentication password | Optional | *None* | `utils/emailService.js` | Password or app-specific password (e.g., Google App Password). |
| `OPENROUTER_API_KEY` | API key for OpenRouter AI API | Optional in dev (Required for AI) | *None* | `utils/openRouterClient.js`, AI Service | Powers automated event idea generation, blueprint suggestions, and project screening. |
| `SITE_URL` | Site URL for OpenRouter ranking headers | Optional | `http://localhost:5173` | `utils/openRouterClient.js` | Passed as `HTTP-Referer` to OpenRouter API. |
| `AI_MAX_TOKENS` | Global token generation cap | Optional | `2048` | `utils/aiConfig.js` | Limits maximum tokens consumed per AI completion request. |
| `AI_SHORTLIST_BATCH_SIZE`| Batch size for automated submission evaluation | Optional | `5` | `utils/aiService.js` | Controls how many submissions are evaluated in parallel batches. |
| `CLOUDINARY_CLOUD_NAME`| Cloudinary Cloud Name | Optional in dev (Required for uploads) | *None* | `utils/storageService.js` | Target cloud account for event banner and document uploads. |
| `CLOUDINARY_API_KEY` | Cloudinary API Key | Optional in dev (Required for uploads) | *None* | `utils/storageService.js` | Public API credential. |
| `CLOUDINARY_API_SECRET`| Cloudinary API Secret | Optional in dev (Required for uploads) | *None* | `utils/storageService.js` | Private API credential. Server-side only. |
| `OAUTH_CALLBACK_BASE_URL`| Base URL for OAuth redirect callbacks | Optional | `http://localhost:5000` | `utils/passport.js` | Used to build `/api/auth/{provider}/callback`. |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 Client ID | Optional | *None* | `utils/passport.js` | Obtained from Google Cloud Console. |
| `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 Client Secret | Optional | *None* | `utils/passport.js` | Obtained from Google Cloud Console. |
| `FACEBOOK_APP_ID` | Facebook OAuth App ID | Optional | *None* | `utils/passport.js` | Obtained from Meta Developers Console. |
| `FACEBOOK_APP_SECRET` | Facebook OAuth App Secret | Optional | *None* | `utils/passport.js` | Obtained from Meta Developers Console. |
| `SMS_ENABLED` | Toggle mobile OTP requirement | Optional | `false` | `routes/auth.js` | When `false`, mobile OTP is bypassed or logged to server console for local testing. |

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
