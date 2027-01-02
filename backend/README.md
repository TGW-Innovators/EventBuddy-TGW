# EventBuddy — Backend API Server

The backend REST API and WebSocket server for **EventBuddy**, powered by Node.js, Express, MongoDB, and Socket.IO.

---

## 1. Tech Stack

- **Runtime**: [Node.js](https://nodejs.org/) (`v22.x` / `v24.x` tested in CI)
- **Web Framework**: [Express 5](https://expressjs.com/)
- **Database & ODM**: [MongoDB](https://www.mongodb.com/) via [Mongoose 9](https://mongoosejs.com/)
- **Authentication**: JWT ([jsonwebtoken](https://github.com/auth0/node-jsonwebtoken)), [bcrypt](https://github.com/kelektiv/node.bcrypt.js), [Passport.js](https://www.passportjs.org/) (Google & Facebook OAuth 2.0)
- **Validation**: [Zod 3](https://zod.dev/)
- **Security & Protection**: [Helmet](https://helmetjs.github.io/), [express-mongo-sanitize](https://github.com/fiznool/express-mongo-sanitize), [express-rate-limit](https://github.com/express-rate-limit/express-rate-limit)
- **Real-Time Communication**: [Socket.IO 4](https://socket.io/) with JWT connection verification
- **File Uploads & Validation**: [Multer 2](https://github.com/expressjs/multer) with magic-byte signature validation (PDF, PPTX, JPEG, PNG, GIF, WebP)
- **File Storage**: Provider-neutral upload interface with a development/test local filesystem adapter and Cloudinary for persistent storage
- **AI Integrations**: [OpenRouter API](https://openrouter.ai/) via [OpenAI SDK](https://github.com/openai/openai-node)
- **Email Delivery**: [Nodemailer](https://nodemailer.com/), [SendGrid](https://sendgrid.com/), and [Resend](https://resend.com/) with automated cron scheduling via [node-cron](https://github.com/node-cron/node-cron)
- **Document Processing**: [pdf-parse](https://www.npmjs.com/package/pdf-parse), [officeparser](https://www.npmjs.com/package/officeparser), [exceljs](https://github.com/exceljs/exceljs), [pdfkit](https://pdfkit.org/)

> [!NOTE]
> Versions listed above are **major versions** (for example, Express 5 means any `5.x` release). The exact semver ranges are declared in [`package.json`](package.json), and `tests/docsVersions.test.js` fails if a documented major version drifts from that file.

---

## 2. Directory Structure

```
backend/
├── middlewares/            # Express request middleware
│   ├── auth.js             # protect (JWT verification) & authorize (role enforcement)
│   └── fileUpload.js       # Multer storage, size limits & magic-byte validation
├── models/                 # Mongoose schemas & domain models
│   ├── Announcement.js     # Live event announcements
│   ├── Community.js        # Community channels and hubs
│   ├── Event.js            # Core hackathon/event schema with tracks and rubrics
│   ├── Form.js             # Custom dynamic forms
│   ├── FormResponse.js     # Submissions for custom forms
│   ├── Message.js          # Chat channel messages and reactions
│   ├── Poll.js             # Community polls and votes
│   ├── Registration.js     # Solo and team event registrations
│   ├── Round.js            # Multi-stage event round specifications
│   ├── ScheduledEmail.js   # Automated/scheduled outbound emails
│   ├── Submission.js       # Project deliverables and AI screening records
│   ├── TeamRequest.js      # Teammate matchmaking requests
│   ├── Track.js            # Competition track categories
│   └── User.js             # User accounts, hashed OTPs, profile completion
├── routes/                 # Express REST endpoint routers
│   ├── admin.js            # Platform stats and role governance (/api/admin)
│   ├── announcements.js    # Event announcements (/api/announcements)
│   ├── auth.js             # Registration, dual OTP, OAuth, login (/api/auth)
│   ├── community.js        # Real-time channels and chat (/api/community)
│   ├── emailScheduler.js   # Email campaigns and triggers (/api/email-scheduler)
│   ├── events.js           # CRUD events, blueprints, rubrics (/api/events)
│   ├── forms.js            # Custom dynamic forms (/api/forms)
│   ├── matching.js         # Teammate recommendation & matching (/api/matching)
│   ├── registrations.js    # Event registrations & invitations (/api/registrations)
│   ├── rounds.js           # Round lifecycle management (/api/rounds)
│   ├── submissions.js      # Project uploads, AI evaluation, exports (/api/submissions)
│   └── tracks.js           # Competition tracks (/api/tracks)
├── socket/                 # Socket.IO event handlers and authentication
│   └── index.js            # Socket server, JWT auth handshake, optional Redis adapter, room listeners
├── templates/              # Outbound HTML email templates
│   └── emails/emailTemplates.js
├── tests/                  # Automated unit and integration tests (node:test)
│   ├── aiConfig.test.js
│   ├── auth.test.js
│   ├── community.test.js
│   ├── emailSecurity.test.js
│   ├── events.test.js
│   ├── fileUpload.test.js
│   ├── rounds.test.js
│   ├── security.test.js
│   └── socket.test.js
├── utils/                  # Utility services and helpers
│   ├── aiConfig.js         # Centralized token budgeting
│   ├── aiService.js        # OpenRouter prompt evaluation and shortlisting
│   ├── emailCron.js        # Background cron runner for scheduled emails
│   ├── emailSanitizer.js   # HTML escaping and URL protocol validation
│   ├── emailService.js     # Multi-provider email transport (SMTP, SendGrid, Resend)
│   ├── errorHandler.js     # AppError class and global Express error middleware
│   ├── openRouterClient.js # OpenAI SDK client configured for OpenRouter
│   ├── passport.js         # Google and Facebook OAuth strategies
│   ├── screeningQueue.js   # In-memory worker queue for AI project evaluation
│   ├── storageService.js   # Cloudinary asset storage interface
│   └── textExtractor.js    # PDF and PPTX text parser for AI screening
├── .env.example            # Backend environment variable template
├── package.json            # Backend dependency manifest
└── server.js               # Express application entry point & DB connection
```

---

## 3. Environment Setup

Copy `.env.example` to `.env` inside the `backend/` directory:

```bash
cp .env.example .env
```

Refer to [docs/ENVIRONMENT.md](../docs/ENVIRONMENT.md) for the complete reference of all backend variables.

### Optional Redis Socket.IO adapter

`REDIS_URL` is optional and configures the shared Redis adapter (`@socket.io/redis-adapter`)
for Socket.IO. The backend reads it in `socket/index.js` during `initSocket()`, and `server.js`
waits for both Redis Pub/Sub connections (`redisReady`) before starting the HTTP listener. If
`REDIS_URL` is set but Redis is unreachable or authentication fails, startup fails instead of
running with a partially configured adapter.

- **When Redis is needed**: Set `REDIS_URL` on every backend replica when you run more than one
  backend instance and need real-time synchronization across instances. The adapter shares room
  broadcasts, server-controlled per-user room lookups, and access-revocation helpers
  (`revokeRegistrationAccess`, `revokeShortlistAccess`, `reconcileEventSockets`) across connected
  instances.
- **Single-process fallback**: When `REDIS_URL` is not set, Socket.IO uses its built-in in-memory
  adapter. This is sufficient for local development and single-instance deployments. Production
  logs a warning and real-time rooms remain local to that process.
- **TLS and network guidance**: Provision a private Redis 7.4+ service and set the same
  `REDIS_URL` on every replica. Use `rediss://` when TLS is required and Redis ACL credentials
  where supported. Never expose Redis to the public internet or place its connection string in
  frontend (`VITE_*`) variables. Keep the Redis endpoint and adapter channel namespace consistent
  across replicas. Configure sticky sessions at the load balancer when HTTP long-polling is
  enabled, or configure WebSocket-only transport consistently, because the adapter does not
  replace Engine.IO session affinity. The adapter uses Redis Pub/Sub, so messages can be lost
  while Redis connectivity is unavailable; rely on cross-instance guarantees only while the
  shared adapter is healthy.

> [!IMPORTANT]
> The Redis adapter synchronizes Socket.IO only. It does not distribute process-local background
> work. The AI screening queue (`utils/screeningQueue.js`), the scheduled email cron runner
> (`utils/emailCron.js`), and other in-process workers still run inside each Node.js process.
> Evaluate and add external queue or worker coordination separately before scaling those
> responsibilities. See [docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md).

---

## 4. File Storage Provider

The backend keeps the same `storageService.upload()` and `storageService.delete()` interface for both providers.

For local development, set:

```dotenv
NODE_ENV=development
STORAGE_PROVIDER=local
```

Local uploads are written beneath `backend/uploads/`, returned as `/uploads/...` paths, and served by the existing Express static route. The AI screening queue reads these paths from the same directory and validates that reads stay inside it. No Cloudinary credentials are needed for this mode.

Local storage is restricted to explicitly configured `NODE_ENV=development` or `NODE_ENV=test`. It is not a production fallback. Production must use Cloudinary with `STORAGE_PROVIDER=cloudinary` and all three `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` values configured. Cloudinary remains the default when `STORAGE_PROVIDER` is omitted; startup fails when production Cloudinary credentials are missing.



---

## 5. Available Scripts

| Command | Purpose |
|---|---|
| `npm start` | Runs `node server.js` to start the backend in production mode. |
| `npm run dev` | Starts the server with `nodemon` for auto-reloading during development. |
| `npm test` | Runs the automated test suite using Node's native test runner (`node --test`). |

---

## 6. Running Tests

```bash
node --check server.js
npm test
```

> [!NOTE]
> **Socket.IO scaling boundary**
> Without `REDIS_URL`, Socket.IO room subscriptions and revocation helpers (`revokeRegistrationAccess`, `revokeShortlistAccess`, `reconcileEventSockets`) operate in memory within the current Node.js process. Set `REDIS_URL` to share them across replicas (see [Optional Redis Socket.IO adapter](#optional-redis-socket-io-adapter)). The AI screening queue (`utils/screeningQueue.js`) and other process-local workers are not distributed by the Socket.IO adapter and still require separate queue or worker coordination for multi-instance deployments.

### Round capacity updates

A positive `maxParticipants` in `PUT /api/rounds/:roundId` must cover all
accepted seats. A team occupies one seat per member. If seven seats are
occupied, a limit of seven is valid. A lower limit returns HTTP 409 with
`errors.occupiedSeats` and `errors.minimumAllowedCapacity` both set to seven.
Other fields in the rejected update stay unchanged. A limit of zero or
`null` allows unlimited submissions. Reservations still track occupancy
so a later capacity change can be checked against concurrent uploads.

### Scheduled round status

Each backend runs a reconciliation pass after database and socket startup and
every minute thereafter. A busy instance skips overlapping ticks. Boundaries
use absolute instants and take effect on the first successful pass at or after
the boundary.

1. Cancelled and completed rounds are terminal until explicitly edited. Set
   `schedulePaused: true` on creation or via organizer/admin
   `PUT /api/rounds/:roundId` to hold a manual status. Set it to false to
   resume. Organizers can also use "Pause automatic schedule" in the Round
   Manager form. Older records default to automatic scheduling.
2. A missing, draft, cancelled or completed parent event freezes its rounds.
   Published and ongoing events wait for eventStart. Delaying an event does
   not shift round dates. When it starts, elapsed rounds go straight to completed.
3. At endDate, upcoming or active becomes completed. Otherwise, at startDate,
   upcoming becomes active. A manually activated round stays active until
   its end. Missing dates disable only their own transition. Overlapping
   rounds advance independently regardless of order.

Workers compare the stored status, dates, event reference and pause flag in
the write. A losing worker sends no notification. Parent event eligibility
is read once per snapshot and is not locked across collections. Socket
notifications are best effort. Reloading fetches persisted state.
## Managing event forms

Event owners and admins can use the form builder to edit a saved form, close
or reopen submissions, and archive a retired form. Closing is reversible.
Archiving is permanent. Both keep the response table, aggregate analytics and CSV export available.

- `PATCH /api/forms/:formId` accepts a subset of the form definition. Send the
  last observed `__v` as `version` to detect stale edits. Set `isPublished` to
  false to close the form. Omit `fields` when editing metadata only.
- `DELETE /api/forms/:formId` archives the form without deleting any records.
  Archived forms cannot be republished or edited.
- Answers use question labels as keys. The first validated submission locks
  the questions before its response is written. If that write fails, the lock
  remains. Forms with existing responses also reject question changes. Create
  a new form to collect answers to different questions.
- `GET /api/forms/:formId/analytics` is available to the event's owning organizer
  or an admin, including closed/archived forms. It returns `totalResponses` and
  ordered `fields` with `label`, `type`, `answeredCount`, `unansweredCount`, and
  `unmappedCount`. Dropdown/radio/checkbox fields additionally return `options`
  (configured option and count pairs, including zeros). Each checkbox option
  counts at most once per response. Percentages in the workspace divide by all
  responses, so multi-select totals can exceed 100%.
- Text, email and textarea summaries count nonblank strings only; they never
  include answer text, email values, response IDs or timestamps. Missing/blank
  values are unanswered; malformed values or answers with no recognized choice
  are unmapped. Older checkbox values not in the current definition are ignored
  while recognized choices still count. Unknown/deleted question labels are
  ignored. The three field counts sum to `totalResponses`; an unsupported legacy
  field type is omitted.
- The endpoint scans responses through a bounded cursor, rather than the
  paginated table or a full in-memory result set. Counts reflect one scan (not a
  transactional snapshot of concurrent submissions); a change to the form
  version during the scan returns 409. Missing forms/events return 404. The
  workspace's Analytics action offers refresh and works independently of the
  existing respondent-level table and CSV export.

## Editing scheduled emails

Event owners and admins can correct a scheduled email until a worker claims it.

- `PUT /api/email-scheduler/:id` accepts any of `subject`, `htmlContent`,
  `targetAudience`, `customRecipients` and `scheduledAt`. Omitted fields keep
  their value and other fields are ignored. The plain-text version is built from
  `htmlContent` when the email is sent.
- Values follow the same rules as scheduling a new email. A new `scheduledAt`
  must also be in the future.
- Only records with status `scheduled` and no processing lease can change. That
  check is part of the write, so an edit and a worker cannot both win. Any other
  record answers 409 and keeps its content and delivery history. This includes
  failed emails waiting for a retry, because some recipients may already have
  the original text.
