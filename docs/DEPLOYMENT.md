# Production Deployment and Operations Runbook

This runbook describes how to deploy and operate EventBuddy using a separately hosted frontend and backend. It reflects the current implementation; it is not a claim that the application already supports horizontally scaled workers.

For the complete variable inventory and local setup, see [ENVIRONMENT.md](./ENVIRONMENT.md). Never commit production `.env` files or place backend secrets in frontend variables.

## 1. Production architecture

A typical deployment has these components:

- **Frontend:** build the Vite application and serve the generated `frontend/dist/` directory from a static host or web server.
- **Backend:** run the Express application from `backend/` as a long-lived Node.js service. The HTTP server also hosts Socket.IO.
- **Database:** a reachable MongoDB deployment (for example, MongoDB Atlas) with backups enabled.
- **File storage:** Cloudinary, which is the storage adapter currently implemented by `backend/utils/storageService.js`.
- **Email provider:** SMTP, SendGrid, or Resend, configured for the application's transactional and scheduled email flows.
- **Optional integrations:** OpenRouter for AI features and Google/Facebook OAuth when those login methods are enabled.

Terminate public TLS at the hosting platform or reverse proxy. Keep MongoDB and provider credentials server-side.

## 2. Configure production environment

Set variables in the backend hosting provider's secret/environment configuration. Do not commit real values.

### Required for production startup

| Variable | Requirement |
| --- | --- |
| `NODE_ENV` | Set to `production`. Enables production error/rate-limit behavior and activates startup checks. |
| `JWT_SECRET` | Required by the production startup check. Use a cryptographically random secret of at least 32 characters; do not reuse development values. |
| `MONGO_URI` or `MONGODB_URI` | Required by the production startup check. Prefer `MONGO_URI`; the legacy `MONGODB_URI` alias is supported. |

The server exits during startup if `JWT_SECRET` or both MongoDB URI variables are missing. It then connects to MongoDB before calling `server.listen()`; a failed database connection exits the process. Although the code contains a localhost MongoDB fallback for non-production use, **do not rely on that fallback in production**.

### Backend URL, port, and browser origin

| Variable | Required / default | Production guidance |
| --- | --- | --- |
| `PORT` | Optional; defaults to `5000` | Use the port assigned by the hosting platform. |
| `CLIENT_URL` | Optional; fallback is `FRONTEND_URL`, then `http://localhost:5173` | Set to the exact public frontend origin, including scheme and any non-default port, with no path. This is the primary CORS origin and is also used for redirects and links. |
| `FRONTEND_URL` | Optional legacy alias | Prefer `CLIENT_URL`; set this only when maintaining a legacy deployment that relies on the alias. |
| `BACKEND_URL` | Optional; code fallback is `http://localhost:5000` | Set to the public HTTPS backend origin when generating backend asset or callback URLs. |
| `JWT_EXPIRES_IN` | Optional; defaults to `7d` | Choose a token lifetime appropriate to your security policy. |

The current Express CORS configuration accepts the single origin in `CLIENT_URL || FRONTEND_URL || localhost` and enables credentials. It is not configured as a comma-separated origin list. If multiple frontend origins are needed, change and review the application CORS policy rather than placing a list in this variable.

### Email delivery

Email configuration is optional for booting the process, but must be valid before relying on OTP, invitations, notifications, or scheduled email delivery.

- `EMAIL_SERVICE`: `smtp` (default), `sendgrid`, or `resend`.
- `EMAIL_FROM`: sender address; use an address/domain verified with the provider.
- SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS`. The documented default host is `smtp.gmail.com` and port is `587`; supply provider-specific values and credentials.
- SendGrid or Resend: set `EMAIL_SERVICE` accordingly and provide `EMAIL_API_KEY`. `RESEND_API_KEY` is also accepted as a backward-compatible Resend alias.

Verify sender-domain authentication and provider quotas before launch. Do not use personal mailbox credentials unless the provider explicitly supports the intended production use.

### File uploads

The current storage service configures Cloudinary from:

- `CLOUDINARY_CLOUD_NAME`
- `CLOUDINARY_API_KEY`
- `CLOUDINARY_API_SECRET`

Configure all three in the backend environment before enabling banner and document uploads. The storage service uploads buffers to Cloudinary and returns secure URLs; it does not implement a durable local-storage fallback. The server also exposes `/uploads` as a static directory, and the screening queue can read legacy local file paths, but an ephemeral container filesystem is not a production file store. Do not switch to local uploads unless you deliberately implement and operate a persistent shared volume and validate all upload, download, and deletion paths.

### Optional feature integrations

| Variables | Needed when |
| --- | --- |
| `OPENROUTER_API_KEY` | AI event ideation and AI submission-screening features are enabled. |
| `SITE_URL` | Optional public site URL sent in OpenRouter request headers; defaults to localhost. |
| `AI_MAX_TOKENS` | Optional AI generation token limit. Defaults to `2048` (range `1`–`16384`). Invalid explicit values cause a startup error. |
| `AI_SHORTLIST_BATCH_SIZE` | Maximum number of candidate submissions per AI shortlist prompt batch, used by `AIService.generateShortlistFromPrompt`. Defaults to `5` (range `1`–`20`). Missing or empty values default to `5`. Invalid values cause a startup error. Does not control background screening queue concurrency or retries. |
| `OAUTH_CALLBACK_BASE_URL` | Set to the public backend base URL when using OAuth; otherwise the code's default is localhost. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth login. Configure the provider's callback URL to `<OAUTH_CALLBACK_BASE_URL>/api/auth/google/callback`. |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Facebook OAuth login. Configure the provider's callback URL to `<OAUTH_CALLBACK_BASE_URL>/api/auth/facebook/callback`. |
| `SMS_ENABLED` | Optional toggle for mobile OTP behavior; default is `false`. Review the route behavior before enabling it in production. |

OAuth provider callback URLs must match the deployed backend URL and the callback URLs registered with each provider. Keep OAuth client secrets on the backend only.

## 3. Prepare MongoDB

1. Provision a production MongoDB database and a dedicated application database user with only the permissions the application needs.
2. Set `MONGO_URI` to the provider's connection string. URL-encode special characters in credentials.
3. Allow network access only from the backend's egress addresses where the database provider supports IP allowlisting. Do not expose the database publicly to all IP addresses as a convenience.
4. Require encrypted database connections, use the provider's TLS-enabled connection string, and keep credentials in the hosting provider's secret store.
5. Confirm the backend can resolve and reach the database from its actual deployment environment.
6. Enable automated backups and define a restore procedure. Test restoration before production launch.

The application connects to MongoDB before opening its HTTP listener. A database outage at startup therefore prevents the backend from becoming available; configure the platform to restart failed processes and alert on repeated restarts.

## 4. Deploy the backend

1. Deploy the repository's `backend/` directory as a Node.js service.
2. Install dependencies using the lockfile-backed install command supported by the repository checkout (normally `npm ci` when `backend/package-lock.json` is present).
3. Configure the production environment variables and secrets described above.
4. Set the start command to `npm start` from the `backend/` directory (the package script runs `node server.js`).
5. Bind the platform-provided `PORT`. The application listens on `process.env.PORT || 5000`.
6. Configure the platform's health-check path as `/api/health` and allow enough startup time for the MongoDB connection.
7. Start with **one backend instance**. Do not increase replica count until the scaling requirements in section 8 are addressed.

The backend creates one HTTP server, attaches Socket.IO to it, and starts the scheduled-email cron module when the server module loads. The screening queue also schedules its in-process startup scan outside test mode.

## 5. Build and deploy the frontend

1. Deploy the repository's `frontend/` directory as a static frontend build.
2. Set `VITE_BACKEND_URL` to the public backend origin, for example `https://api.example.com`. This value is compiled into browser JavaScript at build time; changing the hosting environment after the build does not rewrite an already-built bundle.
3. Install dependencies using the frontend lockfile when present (normally `npm ci`).
4. Run `npm run build` from `frontend/` and publish the generated `frontend/dist/` directory.
5. Configure the static host to serve the SPA entry point for client-side routes while leaving backend API and Socket.IO paths routed to the backend.
6. Use HTTPS for the frontend and backend. Avoid mixed-content configurations.

In local development, Vite proxies `/api` to `http://localhost:5000`. That Vite development proxy is not a production reverse proxy and does not provide production API or Socket.IO routing.

## 6. CORS, reverse proxy, HTTPS, and Socket.IO

### CORS and credentials

- Set backend `CLIENT_URL` to the exact HTTPS frontend origin.
- The backend enables CORS credentials. Keep the frontend and backend origins explicit; do not use a wildcard origin with credentialed requests.
- Set `VITE_BACKEND_URL` to the public backend origin used by the Socket.IO client.
- If the deployment uses one public origin with path routing, configure the proxy to route `/api/`, `/socket.io/`, and `/uploads/` to the backend and serve the frontend for application routes. In that topology, configure `CLIENT_URL` to the public frontend origin.

### Reverse proxy requirements

The Express app sets `trust proxy` to `1`, assuming one trusted proxy hop. Ensure the hosting topology matches this assumption; if there are multiple proxy hops or a different trust boundary, review the Express trust-proxy setting before deployment. Incorrect proxy trust can affect client IP interpretation and rate limiting.

Configure the proxy/load balancer to:

- Forward the original `Host` and protocol information and the platform's client IP header.
- Route `/api/*` requests to the backend without rewriting API paths unexpectedly.
- Route `/socket.io/*` to the same backend service.
- Support HTTP/1.1 WebSocket upgrade requests, forwarding both `Upgrade` and `Connection` headers.
- Use a sufficiently long idle/read timeout for persistent WebSocket connections.
- Permit the Socket.IO polling transport as a fallback, or deliberately configure and test a WebSocket-only deployment end to end.

The frontend Socket.IO client currently requests transports `websocket` and `polling`, uses credentials, and connects to `VITE_BACKEND_URL`. A proxy that handles ordinary HTTP but drops WebSocket upgrades can leave real-time features disconnected even while REST endpoints work.

Use valid TLS certificates and redirect public HTTP traffic to HTTPS. Configure secure HTTPS URLs for `CLIENT_URL`, `BACKEND_URL`, `VITE_BACKEND_URL`, and OAuth callback URLs as appropriate.

## 7. File storage, cron, and screening operations

### File storage

Cloudinary is the implemented upload adapter. Verify a real upload and deletion in the production Cloudinary account before opening the service to users. Confirm account limits, access controls, retention, and backups/export requirements with the provider.

Do not treat the backend container's local `backend/uploads` directory as durable storage. Local files may disappear on redeploy or be unavailable to another instance. If the deployment intentionally uses local files for legacy records, provide persistent storage and a migration/backup plan; new production uploads should use the configured Cloudinary service.

### Scheduled email processing

`backend/utils/emailCron.js` registers a cron task in each backend process and checks every minute for due records. It is not a separate worker service and there is no distributed scheduler/leader-election mechanism in the current implementation. Run only one backend replica while this cron runner is enabled, otherwise multiple instances may attempt to process the same due email.

Monitor provider delivery, failed counts, application logs, and scheduled-email records. A successful HTTP response or a running cron timer does not prove that recipients received the messages. Configure provider-side bounce/delivery monitoring as available.

### AI screening queue

`backend/utils/screeningQueue.js` is an in-process queue with an in-memory `isProcessing` guard and a startup scan. Queue state is stored in MongoDB submission status fields, but there is no separate durable worker service or distributed coordination/lease protocol in this implementation. Keep a single backend instance for screening operations, monitor logs and stuck `screening` records, and ensure Cloudinary URLs remain reachable by the backend.

## 8. Scaling limitations and shared infrastructure

**Do not run multiple backend replicas with the current process-local coordination as if the application were horizontally scalable.** The current implementation has these limitations:

- Socket.IO room membership, connection state, and live access-revocation operations are process-local. Multiple replicas need a compatible shared Socket.IO adapter (for example, a Redis adapter) and a tested cross-instance event/revocation design.
- If Socket.IO polling is enabled across multiple replicas, the load balancer must provide session affinity (sticky sessions) unless the deployment is explicitly configured and verified to avoid polling. WebSocket upgrades must be forwarded correctly.
- Screening queue coordination and the scheduled-email cron runner are not implemented as independently deployed, distributed workers. A shared queue with atomic claiming/leases and a single elected scheduler or dedicated worker deployment is required before safely scaling those responsibilities.
- Local filesystem paths are not shared between replicas. Use Cloudinary or another shared object-storage adapter for uploads and file retrieval.

Before increasing replica count, implement and test shared Socket.IO coordination, distributed background-job ownership, and shared file storage. A shared MongoDB database alone does not provide cross-process Socket.IO rooms, cron leadership, or durable worker coordination.

## 9. Health checks and post-deployment verification

The backend exposes separate liveness and readiness endpoints:

- **Liveness (`GET /api/health`)**: Returns HTTP `200` (`{ "success": true, "status": "alive", "message": "EventBuddy API is online" }`) whenever the Node.js process is running.
- **Readiness (`GET /api/health/ready`)**: Verifies the MongoDB connection state (`mongoose.connection.readyState === 1`) and executes a lightweight database `ping`. Returns HTTP `200` (`{ "success": true, "status": "ready", "dependencies": { "database": "connected" } }`) when ready, or HTTP `503` (`{ "success": false, "status": "not_ready", ... }`) when MongoDB is disconnected or unreachable, without exposing credentials or connection strings.

After deployment, verify the following:

- [ ] Backend starts with `NODE_ENV=production`, a strong `JWT_SECRET`, and a valid MongoDB URI; logs show a successful database connection and the server listening on the assigned port.
- [ ] `GET https://<backend-host>/api/health` returns HTTP `200` (liveness) and `GET https://<backend-host>/api/health/ready` returns HTTP `200` (readiness).
- [ ] Frontend loads over HTTPS, client-side routes resolve, and browser network requests reach the expected backend.
- [ ] CORS allows the configured frontend origin and credentialed authenticated API requests work; an unrelated origin is not unintentionally allowed.
- [ ] Socket.IO connects through the production proxy; confirm a WebSocket upgrade in browser developer tools and exercise a real-time event/room workflow.
- [ ] A test upload succeeds to Cloudinary, the returned URL is usable, and deletion behaves as expected.
- [ ] Send a controlled test email and verify provider acceptance and actual delivery. Verify scheduled email processing on the single running instance.
- [ ] If AI features are enabled, make a controlled test request and check provider errors/quotas.
- [ ] If OAuth is enabled, complete a login round trip and verify the registered callback URL and final frontend redirect.
- [ ] Confirm logs and alerts capture startup failures, MongoDB disconnects, repeated restarts, email failures, screening errors, and provider outages.
- [ ] Confirm database backups and the documented restore process.

## 10. Operations and incident response

- Keep production secrets in the hosting provider's secret manager and rotate them through a planned deployment. Never paste secrets into issue comments or logs.
- Deploy from reviewed commits. Keep frontend and backend release versions identifiable so an incident can be traced to a release.
- Monitor backend process restarts, database availability/connection errors, API error rates, WebSocket disconnects, email delivery failures, screening backlog, and Cloudinary usage.
- For a failed release, roll back to the previous known-good application revision and verify database compatibility before rolling back schema/data changes.
- Back up MongoDB and retain a tested restore procedure. Maintain provider-specific recovery contacts and quotas.
- For suspected security vulnerabilities, follow [SECURITY.md](../SECURITY.md); do not disclose vulnerability details in public issues.

---

**Implementation note:** This runbook documents the behavior visible in the repository today. In particular, the health endpoint is shallow, the cron and screening worker are process-local, and the upload service is Cloudinary-backed. Revisit this document whenever those implementation details change.
