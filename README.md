# EventBuddy

**EventBuddy** is a full-stack event and hackathon operations platform. It combines event lifecycle management, multi-stage rounds, automated evaluation rubrics, participant matching, dynamic custom form building, real-time live synchronization, and AI-assisted workflows to empower organizers and participants.

> [!NOTE]
> **Licensing Notice (Pending Release Approval)**
> This repository is publicly visible for review and evaluation, but its formal open-source license (**MIT License**, intended) is **pending copyright-holder confirmation and approval from TGW-Innovators**. Public visibility alone does not grant permission to copy, modify, or redistribute the software until an approved `LICENSE` file is published in the repository root.

---

## 1. Problem Statement

Organizing hackathons, technical symposia, and academic competitions requires juggling fragmented tools:
- Form builders for registration that lack team logic or validation.
- Manual email tools that cannot automate multi-stage notifications.
- Disconnected spreadsheets for judging that lead to inconsistent scoring.
- Real-time event coordination (live countdown timers, announcements) distributed across chat apps.
- High volume project submission reviews that overwhelm volunteer judges.

EventBuddy addresses these operational challenges by consolidating the entire event lifecycle into a unified platform.

---

## 2. Project Objectives

- **Unified Lifecycle Management**: Manage event drafts, publishing, registrations, live phases, and final results in one cohesive system.
- **Fair & Streamlined Evaluation**: Provide customizable scoring rubrics, AI-assisted pre-screening, and structured judge evaluation panels.
- **Real-Time Participant Engagement**: Synchronize countdown timers, live announcements, and community discussions via WebSockets.
- **Extensible Architecture**: Provide modular services for emails, storage, AI LLMs, and OAuth providers that can be swapped without rewriting business logic.
- **Contributor Readiness**: Maintain clear documentation, deterministic testing, safe configuration defaults, and an approachable structure for community contributors, including participants in Winter of Code Social (WOCS) once licensing is finalized.

---

## 3. Major Features

### Event Management & Discovery
- **Event Lifecycle Tracking**: Support for `draft`, `published`, `ongoing`, `completed`, and `cancelled` states.
- **Multi-Track Competitions**: Create specialized tracks (e.g., AI/ML, Web3, FinTech) with custom problem statements.
- **Multi-Stage Rounds**: Configure sequential rounds (e.g., Idea Submission, Prototype, Grand Finale) with individual deadlines. Participants and teams can submit once per round; submissions not tied to a round are limited to one per event.
- **Round loading**: [Retry a failed request](docs/round-load-error.png) to reload the event rounds. Refresh keeps the last loaded list visible if the server is unavailable.
- **Live Team Monitoring**: [Load registrations and submissions separately](docs/monitoring-pages.png). Load all pages of both lists to filter confirmed teams without submissions.
- **Banner Customization**: Organizer banner uploads with server-side magic-byte image validation.

### Registration & Team Formation
- **Flexible Entry**: Support for both solo competitors and multi-member teams.
- **Teammate Invitations**: Send email invitations with automated acceptance/decline tracking.
- **Dual OTP Verification**: Secure account verification with email and mobile OTP flows.
- **Automated Teammate Matching**: Match participants based on skills, interests, and event requirements.

### AI-Assisted Workflows (OpenRouter / OpenAI SDK)
- **Event Blueprint Generation**: Generate hackathon themes, tracks, problem statements, and prize suggestions on demand.
- **Submission Pre-Screening**: Automated document parsing (PDF and PPTX) with AI-powered relevance and scoring analysis.
- **Screening filters**: In the organizer Submissions tab, choose [Screening Pending, Screening or Screened](docs/screening-filters.png) to narrow the loaded projects. All restores the full loaded list.
- **Candidate Shortlisting**: Natural-language prompt-guided shortlisting of project deliverables.

### Custom Form Engine
- **Dynamic Form Builder**: Build custom participant surveys, check-in forms, and feedback questionnaires.
- **AI Form Generator**: Generate domain-specific form fields from natural language prompts.
- **Multi-Format Export**: Export responses to CSV for offline analysis.

### Real-Time Live Operations (Socket.IO)
- **Dual Live Countdown Timer**: Synchronized countdown clocks for round deadlines with organizer override broadcasts.
- **Live Announcements**: Real-time broadcast banners for urgent schedule changes and announcements.
- **Community Chat & Polls**: Channel-based community discussions and live voting.

### Email Automation & Scheduling
- **Multi-Provider Dispatch**: Seamless switching between SMTP, SendGrid, and Resend.
- **Automated Scheduler**: Schedule email broadcasts to specific target segments (all registered, shortlisted, rejected) with a background cron engine.

---

## 4. User Roles & Permissions

The platform enforces strict role-based access control (RBAC) across both API middleware and client-side route guards:

| Role | Responsibilities & Capabilities |
|---|---|
| **Participant** | Discovers events, registers solo or as a team, responds to team invites, submits deliverables (PDF/PPTX), accesses live event timers, and participates in community channels. |
| **Organizer** | Creates and edits events, configures tracks and rounds, uploads banners, defines evaluation rubrics, schedules automated emails, builds custom forms, reviews submissions, and manages live timers. |
| **Judge** | Assigned to specific events to evaluate submissions according to defined weighted rubrics and submit scores. |
| **Administrator** | System-wide administrator capable of managing user roles, viewing platform-wide health metrics, and governing events. |

---

## 5. Technology Stack

### Frontend
- **Framework**: React 19, Vite 8, JavaScript
- **Styling**: Tailwind CSS 3, PostCSS, Autoprefixer
- **Routing**: React Router v7
- **Motion & UI**: Framer Motion 12, GSAP 3, Lenis, Lucide React, Recharts 3
- **Network & State**: Axios, Socket.IO Client, React Hot Toast

### Backend
- **Runtime & Server**: Node.js (`v22.x` / `v24.x` tested in CI), Express 5
- **Database**: MongoDB via Mongoose 9
- **Authentication**: JWT, bcrypt, Passport.js (Google & Facebook OAuth 2.0)
- **Security**: Helmet, express-mongo-sanitize, express-rate-limit, Zod
- **Real-Time**: Socket.IO 4 with token authentication verification
- **File Handling**: Multer 2 with magic-byte signature validation
- **Cloud Storage**: Cloudinary SDK
- **AI Integration**: OpenRouter API via OpenAI SDK
- **Email Delivery**: Nodemailer, SendGrid Mail, Resend, node-cron
- **Document Processing**: pdf-parse, officeparser, exceljs, pdfkit

> [!NOTE]
> Backend library versions above are **major versions** (for example, Express 5 means any `5.x` release). The exact semver ranges are declared in [`backend/package.json`](backend/package.json), and `backend/tests/docsVersions.test.js` fails if a documented major version drifts from that file.

---

## 6. System Architecture

```mermaid
flowchart TD
    Client["Client Browser<br/>(React 19 + Vite + Tailwind)"]

    subgraph ReverseProxy["Development / Ingress"]
        ViteProxy["Vite Dev Proxy<br/>(:5173 /api -> :5000)"]
    end

    subgraph BackendAPI["EventBuddy Express Server (:5000)"]
        Router["Express Routers<br/>(Auth, Events, Submissions, Forms)"]
        AuthMiddleware["Security & Auth Middleware<br/>(JWT protect, RBAC authorize, RateLimit, MongoSanitize)"]
        SocketServer["Socket.IO Server<br/>(Live Timer, Announcements, Community)"]
        CronService["Email Scheduler Cron<br/>(node-cron)"]
    end

    subgraph StorageLayer["Data & File Storage"]
        MongoDB[("MongoDB Database<br/>(Users, Events, Submissions)")]
        Cloudinary["Cloudinary<br/>(Event Banners & Project Deliverables)"]
    end

    subgraph ExternalServices["External APIs"]
        OpenRouter["OpenRouter API<br/>(AI Blueprints & Screening)"]
        EmailProviders["Email Transports<br/>(SMTP / SendGrid / Resend)"]
        OAuthProviders["OAuth 2.0<br/>(Google & Facebook)"]
    end

    Client -->|HTTP REST /api| ViteProxy --> Router
    Client -->|WebSocket| SocketServer
    Router --> AuthMiddleware
    AuthMiddleware --> MongoDB
    Router --> Cloudinary
    Router --> OpenRouter
    Router --> OAuthProviders
    CronService --> EmailProviders
```

---

## 7. Repository Structure

```
EventBuddy/
├── .github/                     # GitHub Actions workflows, automation scripts & templates
│   ├── ISSUE_TEMPLATE/          # Bug report, feature request, docs templates & config.yml
│   ├── scripts/                 # Modular GitHub contributor & maintainer automation helpers
│   ├── scripts-tests/           # Offline unit & workflow validation tests (node:test)
│   ├── workflows/               # CI, CodeQL & contributor/PR automation workflows
│   ├── dependabot.yml           # Automated dependency update configuration
│   └── PULL_REQUEST_TEMPLATE.md # Contributor pull request checklist
├── backend/                     # Node.js & Express REST API server
│   ├── middlewares/             # JWT auth, RBAC & magic-byte upload validation
│   ├── models/                  # Mongoose domain models
│   ├── routes/                  # Express route controllers
│   ├── socket/                  # Authenticated Socket.IO handlers (single-process in-memory)
│   ├── templates/               # Outbound HTML email templates
│   ├── tests/                   # Automated unit and integration test suites
│   ├── utils/                   # Storage, email, AI & error handling utilities
│   ├── .env.example             # Backend environment template
│   ├── package.json             # Backend dependencies and scripts
│   └── server.js                # Express entry point
├── frontend/                    # React 19 + Vite single-page application
│   ├── public/                  # Public static assets and icons
│   ├── src/                     # React components, context, pages & services
│   ├── tests/                   # Frontend unit tests
│   ├── .env.example             # Frontend environment template
│   ├── package.json             # Frontend dependencies and scripts
│   └── vite.config.js           # Vite configuration with /api proxy
├── docs/                        # Project documentation
│   ├── automation/              # Maintainer & contributor automation architecture guide
│   ├── CONTRIBUTOR_STARTER_TASKS.md # Curated starter tasks for contributors
│   └── ENVIRONMENT.md           # Full environment variable reference
├── eventbuddy-scroll-animation/ # Hero animation design requirements (large MP4 assets gitignored)
├── .gitignore                   # Multi-tier Git ignore configuration
├── CODE_OF_CONDUCT.md           # Community standards and pledge
├── CONTRIBUTING.md              # Contributor onboarding guide
├── GOVERNANCE.md                # Maintenance roles and decision-making model
├── README.md                    # Primary repository documentation
├── SECURITY.md                  # Vulnerability disclosure policy & deployment notes
└── SUPPORT.md                   # User and contributor support guide
```

---

## 8. Prerequisites

Ensure your local development environment meets these minimum requirements:

- **Node.js**: `v22.x` or `v24.x` (Active LTS release lines recommended)
- **npm**: `v10.x` or later
- **MongoDB**: A MongoDB **replica set**, either a local single-node replica set (`mongodb://127.0.0.1:27017/EventBuddy?replicaSet=rs0`) or a free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster. A standalone local MongoDB server is **not** enough, because some features use multi-document transactions (see [Step 4](#step-4-start-mongodb-as-a-single-node-replica-set)).
- **Git**: Latest version

---

## 9. Local Installation & Setup

### Step 1: Clone the Repository

```bash
git clone https://github.com/TGW-Innovators/EventBuddy-TGW.git
cd EventBuddy-TGW
```

### Step 2: Configure Environment Variables

1. **Backend**:
   ```bash
   cd backend
   cp .env.example .env
   ```
   *Edit `backend/.env` with your values. The default `MONGO_URI` (`mongodb://127.0.0.1:27017/EventBuddy?replicaSet=rs0`) expects a local single-node replica set, set up in [Step 4](#step-4-start-mongodb-as-a-single-node-replica-set). If you use MongoDB Atlas, replace `MONGO_URI` with your Atlas connection string instead. See [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) for details.*

2. **Frontend**:
   ```bash
   cd ../frontend
   cp .env.example .env
   cd ..
   ```

### Step 3: Install Dependencies

Install backend and frontend dependencies using clean install:

```bash
# Install backend dependencies
cd backend
npm ci

# Install frontend dependencies
cd ../frontend
npm ci
cd ..
```

### Step 4: Start MongoDB as a Single-Node Replica Set

EventBuddy uses MongoDB multi-document transactions so related database changes are saved together or not at all. Transactions only work on a replica set (or a sharded cluster), so a standalone `mongod` will fail for these features:

- **Event registration**: seat reservations and capacity checks
- **Waitlist promotion**: moving waitlisted participants into freed seats
- **Event deletion**: removing an event together with its related data
- **Integration tests**: the transaction-backed registration tests (set `TEST_MONGO_URI=mongodb://127.0.0.1:27017/?replicaSet=rs0`)

**Option A: Local MongoDB (single-node replica set)**

1. Start `mongod` with a replica set name:
   ```bash
   mongod --replSet rs0
   ```
   *If MongoDB runs as a system service, add `replication.replSetName: rs0` to your `mongod.conf` (`mongod.cfg` on Windows) and restart the service instead.*

2. In a new terminal, initialize the replica set (only needed once):
   ```bash
   mongosh "mongodb://127.0.0.1:27017" --eval "rs.initiate()"
   ```

3. Make sure `backend/.env` uses the matching connection string (already the default in `backend/.env.example`):
   ```env
   MONGO_URI=mongodb://127.0.0.1:27017/EventBuddy?replicaSet=rs0
   ```

**Option B: MongoDB Atlas (managed alternative)**

Atlas clusters are already replica sets, so no extra setup is needed. Set `MONGO_URI` in `backend/.env` to your Atlas connection string:
```env
MONGO_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/<dbname>?retryWrites=true&w=majority
```

---

## 10. Starting the Application

Run the backend and frontend in separate terminal windows:

### Terminal 1: Backend Server

```bash
cd backend
npm run dev
```
*The backend API server will start on `http://localhost:5000`.*

### Terminal 2: Frontend Client

```bash
cd frontend
npm run dev
```
*The Vite development server will start on `http://localhost:5173`.*

Open your browser to [http://localhost:5173](http://localhost:5173).

### Public event discovery

`GET /api/events` accepts an optional `status` filter for `published`, `ongoing`, or `completed` events (case-insensitive). When omitted or set to `All`, the filter defaults to `published`. The endpoint returns public events only and rejects unsupported statuses. Results are paginated with optional `page` (default `1`) and `limit` (default `10`, maximum `50`) query parameters, both positive integers; invalid values, or a `limit` above 50, return HTTP 400. Each event includes a `trackCount`, and the response includes `totalPages`, `currentPage`, and `totalCount`.

### Event announcements

`GET /api/announcements/event/:eventId` returns one page of the announcements the caller may see, pinned first and then newest first. The optional `limit` query parameter is a positive integer (default `20`, maximum `50`). The response's `pagination` object contains `limit`, `hasMore`, and `nextCursor`; pass `nextCursor` back as `cursor` to get the next page. It is `null` on the last page. Invalid values, or a `limit` above 50, return HTTP 400. Announcements published or deleted between requests do not shift later pages.

### Nearby event discovery

`GET /api/events/nearby` returns up to 100 public events after applying the title search, category, and status filters. With both `lat` and `lng`, it includes virtual events at distance zero and in-person events with a recorded location within `radius` kilometers (50 km by default). Results are ordered by distance and then event ID. Without coordinates, results are ordered by event ID and have a null distance. The response's `count` is the number of events returned.

---

## 11. Testing & Building

### Backend Tests

Execute the backend syntax check and automated test suite (AI config, Auth, Community/Announcements HTTP auth, Email Security, Events, File Upload, Rounds & Shortlists, Security, Socket.IO):

```bash
cd backend
node --check server.js
npm test
```

### Frontend Tests & Build

Execute the frontend unit test suite and production build:

```bash
cd frontend
npm test
npm run build
```

### GitHub Automation Tests

Execute offline unit and workflow validation tests for repository automation helpers:

```bash
node --test .github/scripts-tests/*.test.mjs
```

---

## 12. Available Scripts Summary

| Directory | Command | Description |
|---|---|---|
| `backend/` | `npm start` | Starts Express server in production mode (`node server.js`). |
| `backend/` | `npm run dev` | Starts server with `nodemon` for auto-reloading during development. |
| `backend/` | `npm test` | Runs backend unit test suites with Node's native test runner. |
| `frontend/` | `npm run dev` | Starts Vite development server at `http://localhost:5173`. |
| `frontend/` | `npm run build` | Compiles production assets into `frontend/dist/`. |
| `frontend/` | `npm run preview` | Locally serves the production build. |
| `frontend/` | `npm test` | Runs frontend unit test suites. |

---

## 13. Troubleshooting

- **MongoDB Connection Failure**: Ensure MongoDB is running as a replica set (see [Step 4](#step-4-start-mongodb-as-a-single-node-replica-set)) and that `MONGO_URI` includes `?replicaSet=rs0`, or verify your MongoDB Atlas IP whitelist and credentials.
- **`Transaction numbers are only allowed on a replica set member or mongos`**: Your local MongoDB is running as a standalone server. Restart it with `--replSet rs0`, run `rs.initiate()` once, and use the `?replicaSet=rs0` connection string (see [Step 4](#step-4-start-mongodb-as-a-single-node-replica-set)).
- **Port In Use (5000 / 5173)**: Change `PORT=5001` in `backend/.env` or adjust `VITE_BACKEND_URL` in `frontend/.env`.
- **CORS Errors**: Verify that `CLIENT_URL` in `backend/.env` matches the URL of your frontend (typically `http://localhost:5173`).
- **File Upload Errors**: Verify that test uploads use supported file types (PDF, PPTX for submissions; JPEG, PNG, GIF, WebP for banners) and do not exceed size limits (10 MB for documents, 5 MB for banners).

---

## 14. Contributing

Contributions from community members, including participants in **Winter of Code Social (WOCS)**, are welcomed subject to repository licensing approval.

Please review [CONTRIBUTING.md](CONTRIBUTING.md) for details on issue assignment, contributor commands, branch naming, coding standards, and our pull request process, [docs/automation/MAINTAINER_AUTOMATION.md](docs/automation/MAINTAINER_AUTOMATION.md) for GitHub automation workflows, and [docs/CONTRIBUTOR_STARTER_TASKS.md](docs/CONTRIBUTOR_STARTER_TASKS.md) for audited backlog items.

---

## 15. Community Standards

We are committed to providing a welcoming, inclusive, and harassment-free environment for all participants. Please read our [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

---

## 16. Security Policy

If you discover a security vulnerability, please review our [SECURITY.md](SECURITY.md) for reporting guidelines and deployment security assumptions. Do not report security issues via public GitHub issues.

---

## 17. Governance & Support

- For technical questions and community help, see [SUPPORT.md](SUPPORT.md).
- For details on project decision-making and maintainer roles, see [GOVERNANCE.md](GOVERNANCE.md).

---

## 18. Licensing

**Release Blocker — Pending Owner Approval:** No `LICENSE` file is currently published in this repository. The project is intended for release under the **MIT License**, subject to formal copyright-holder confirmation and release approval from the repository owners (**TGW-Innovators**). Until an approved `LICENSE` file is committed to the repository, public visibility does not grant permission to reuse, modify, or distribute this codebase.
