# Contributing to EventBuddy

Welcome, and thank you for your interest in contributing to **EventBuddy**! Whether you are preparing documentation, tests, or bug fixes for **Winter of Code Social (WOCS)** or general maintenance, please review these guidelines carefully.

> [!NOTE]
> **Licensing Status Notice**
> An intended MIT `LICENSE` file is currently **pending copyright-holder approval** from **TGW-Innovators**. Public repository visibility alone does not grant reuse or redistribution rights until an approved `LICENSE` file is merged into `main`.

This document outlines the contribution workflow, automated issue commands, coding standards, and expectations for the repository.

---

## 1. Code of Conduct

All contributors and community participants are expected to adhere to our [Code of Conduct](CODE_OF_CONDUCT.md). Please treat fellow contributors with respect and kindness.

---

## 2. Contribution Areas

We welcome contributions across several core areas:
- **Bug Fixes**: Resolving reproducible bugs in backend routes, socket handlers, or frontend pages.
- **Automated Testing**: Writing unit and integration tests for untested endpoints and UI components.
- **Documentation**: Improving setup tutorials, API docs, architecture diagrams, and inline code comments.
- **Security & Hardening**: Strengthening validation, error sanitization, authorization checks, and rate limits.
- **Accessibility & UX**: Improving accessibility (a11y), responsive design, and user feedback in the frontend.

---

## 3. Before Starting Work

To ensure smooth collaboration and prevent duplicate effort:

1. **Check Existing Issues**: Search GitHub Issues and Pull Requests to verify that the issue or feature is not already being addressed.
2. **Claim an Issue**:
   - For **WOCS participants** and general contributors, ensure the open issue is assigned to you before starting work.
   - Comment `/claim` on an open, unlocked, unassigned issue to assign yourself automatically. Once verified, the automation confirms your assignment and shares contributor community details.
   - For **WOCS issues** (issues carrying `wocs` / `level 1|2|3`): the issue must carry `wocs` and one difficulty level (`level 1`, `level 2`, or `level 3`), contributors may hold at most **3 active open WOCS assignments** concurrently, and automated WOCS assignments allow **6 days (144 hours)** to open a linked PR before releasing for inactivity. Non-WOCS maintenance issues are exempt from WOCS caps and expiry.
   - Comment `/status` to check current assignment eligibility and your active WOCS count, `/unclaim` to release your own assignment, or `/help` for the full command summary. Maintainers and mentors can still use `/assign @username` for manual assignments when needed.
   - See [docs/automation/MAINTAINER_AUTOMATION.md](docs/automation/MAINTAINER_AUTOMATION.md) for full details on issue and pull-request automation rules.
3. **Propose Substantial Changes First**:
   - If you plan to introduce a new architectural pattern, dependency, or major workflow change, open an issue first to align with maintainers.

---

## 4. Development Environment & Prerequisites

Ensure you have the following installed:
- **Node.js**: `v22.x` or `v24.x` (Active LTS release lines recommended)
- **npm**: `v10.x` or later
- **MongoDB**: MongoDB replica set (local single-node replica set or MongoDB Atlas; transactions are required for capacity-safe registration and waitlist promotion)
- **Git**: Installed and configured

---

## 5. Local Setup Step-by-Step

### 1. Fork & Clone
```bash
git clone https://github.com/<your-username>/EventBuddy-TGW.git
cd EventBuddy-TGW
git remote add upstream https://github.com/TGW-Innovators/EventBuddy-TGW.git
```

### 2. Configure Environment Files
```bash
# Backend configuration
cd backend
cp .env.example .env

# Frontend configuration
cd ../frontend
cp .env.example .env
cd ..
```
*Review [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) for variable explanations and local MongoDB replica-set setup. Registration and waitlist transactions require a replica set or MongoDB Atlas.*

### 3. Install Dependencies
```bash
# Backend clean install
cd backend
npm ci

# Frontend clean install
cd ../frontend
npm ci
cd ..
```

### 4. Run the Development Servers
Open two terminal windows:

- **Terminal 1 (Backend)**:
  ```bash
  cd backend
  npm run dev
  ```
- **Terminal 2 (Frontend)**:
  ```bash
  cd frontend
  npm run dev
  ```

---

## 6. Branching & Git Conventions

- **Never commit directly to `main`**.
- Create a focused branch off `main` using descriptive prefixes:
  - `feature/<short-description>` (e.g., `feature/team-invite-qr`)
  - `fix/<short-description>` (e.g., `fix/auth-dual-otp-expiry`)
  - `docs/<short-description>` (e.g., `docs/api-endpoints-guide`)
  - `test/<short-description>` (e.g., `test/registration-routes`)
- Keep commits small, atomic, and well-described.

---

## 7. Coding Standards & Best Practices

1. **Preserve Existing Architecture**:
   - Backend follows Express router/middleware/model separation with Mongoose.
   - Frontend uses React 19, functional components, hooks, Tailwind CSS, and Axios services.
2. **Input Validation**:
   - Validate untrusted input in the backend using **Zod**.
   - Validate file uploads using magic-byte inspections (see `backend/middlewares/fileUpload.js`).
3. **Security First**:
   - Never hardcode secrets, API keys, or private tokens.
   - Do not trust client-supplied user IDs or roles; always rely on `req.user` verified via JWT.
   - Sanitize error messages in production to avoid leaking database schemas or internal stack traces.
4. **No Unnecessary Dependencies**:
   - Avoid adding large third-party libraries for trivial utilities. Discuss new dependencies with maintainers.

---

## 8. Testing Requirements

All contributions must pass local tests before submitting a pull request:

```bash
# Run backend syntax check and tests
cd backend
node --check server.js
npm test

# Run frontend tests & production build
cd ../frontend
npm test
npm run build

# Run GitHub automation tests (if editing .github/)
cd ..
node --test .github/scripts-tests/*.test.mjs
```

- If you add a new endpoint or utility, provide accompanying unit or integration tests in `backend/tests/` or `frontend/tests/`.
- Do not mark checks as passed unless you have actually executed them locally.

---

## 9. Pull Request Process

When your changes are tested and ready:

1. **Push to Your Fork**:
   ```bash
   git push origin feature/your-feature-name
   ```
2. **Open a Pull Request**:
   - Open a PR against the `main` branch of `TGW-Innovators/EventBuddy-TGW` (use a Draft PR if work is still in progress).
   - Fill out the provided [Pull Request Template](.github/PULL_REQUEST_TEMPLATE.md) completely (`## Description`, `## Summary of Changes`, `## Testing & Verification`, etc.).
   - Reference the open issue assigned to you using a GitHub closing keyword (e.g., `Closes #42`).
   - Include screenshots or screen recordings for any visible UI changes.
   - **Automated PR Management & WOCS Labels**: Labels from your linked issue (plus file-based category labels), PR author assignment, and maintainer review requests (when ready for review) are handled automatically. Official `wocs` and `level 1` / `level 2` / `level 3` labels may only originate from a valid linked issue or be applied by authorized maintainers/mentors (`/level <1|2|3>`). Do not attempt to self-assign arbitrary WOCS difficulty labels.
3. **Code Review**:
   - Maintainers will review your submission and may request revisions.
   - Respond constructively to feedback and push updates directly to your branch.

---

## 10. Starter Tasks for New Contributors

If you are looking for an issue to begin with, please consult [docs/CONTRIBUTOR_STARTER_TASKS.md](docs/CONTRIBUTOR_STARTER_TASKS.md) for curated, prioritized tasks ranked by difficulty.
