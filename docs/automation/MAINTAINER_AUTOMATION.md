# EventBuddy GitHub Contributor & Maintainer Automation Guide

This document describes the automated GitHub Actions workflows, helper scripts, permissions, commands, and repository-level settings currently implemented in `.github/`.

---

## 1. Workflow Inventory

| Workflow File | Trigger | Purpose | Permissions | Invoked Script |
|---|---|---|---|---|
| `.github/workflows/ci.yml` | `push` (`main`), `pull_request` (`main`: `opened`, `reopened`, `synchronize`, `ready_for_review`) | Runs backend syntax check & tests (Node 22.x & 24.x), frontend tests & build (Node 22.x & 24.x), automation unit tests, workflow security check, and SHA-256 verified `actionlint` (configured via `.github/actionlint.yaml`). | `contents: read` | `node --test .github/scripts-tests/*.test.mjs`, `node .github/scripts-tests/validate-workflows.mjs` |
| `.github/workflows/codeql.yml` | `push` (`main`), `pull_request` (`main`), weekly Monday `06:00 UTC` cron | Runs CodeQL security and quality analysis across `javascript-typescript` and `actions` (workflow files). | `actions: read`, `contents: read`, `security-events: write` | GitHub `codeql-action` (`v4.39.7`, pinned to `536ab0cf61cdc964bbc218ac93b5274e7c297b2c`) |
| `.github/workflows/issue-intake.yml` | `issues: [opened]` | Posts one idempotent onboarding welcome comment on human-created issues using marker `<!-- eventbuddy:issue-intake:v1 -->`, strict `github-actions[bot]` authorship verification, and marker-reconciled recovery. Ignores bots and PRs. | `contents: read`, `issues: write` | `.github/scripts/issue-intake.mjs` |
| `.github/workflows/issue-commands.yml` | `issue_comment: [created]` | Processes standalone contributor and maintainer commands under a serialized repository-wide concurrency queue (`issue-commands-${{ github.repository }}`, `queue: max`, `cancel-in-progress: false`). Dispatches PR policy revalidation on assignment/label changes. | `contents: read`, `issues: write`, `pull-requests: write`, `actions: write` | `.github/scripts/issue-command.mjs` |
| `.github/workflows/issue-assignment-expiry.yml` | `schedule: ['0 * * * *']`, `workflow_dispatch` | Hourly scanner sharing the repo-wide `issue-commands-${{ github.repository }}` (`queue: max`) lock. Releases expired WOCS automated `/claim` assignments (144 hours / 6 days without a timely qualifying PR), recovers incomplete expiry notifications, preserves manual maintainer assignments and voluntary `/unclaim` releases, and dispatches PR policy revalidation. | `contents: read`, `issues: write`, `pull-requests: read`, `actions: write` | `.github/scripts/issue-assignment-expiry.mjs` |
| `.github/workflows/pull-request-intake.yml` | `workflow_run` (`Pull Request Policy`: `completed`), `workflow_dispatch` | Trusted default-branch workflow that posts one idempotent PR contributor onboarding welcome (`<!-- eventbuddy:pr-intake:v1 -->`), automatically assigns the PR author, and requests review from `vars.PR_REVIEWER` once ready for review (verifying against current PR head `APPROVED` reviews). Executes all three operations independently so one failure does not block sibling steps. | `contents: read`, `pull-requests: write` | `.github/scripts/pr-intake.mjs` |
| `.github/workflows/pull-request-labeler.yml` | `workflow_run` (`Pull Request Policy`: `completed`), `workflow_dispatch` | Trusted default-branch workflow that inherits allowlisted labels (`PROPAGATABLE_ISSUE_LABELS`, excluding administrative labels like `wontfix`/`duplicate`/`good first issue`/`good-pr`) from a single unambiguous verified linked issue (skipping inheritance with a warning when multiple issues are linked), adds path-based allowlisted category labels (`backend`, `frontend`, `documentation`, `testing`, `github-actions`, `ci`) via `.github/labeler.yml`, verifies final PR state, and dispatches read-only policy & label-check revalidation only when labels change. | `contents: read`, `issues: read`, `pull-requests: write`, `actions: write` | `.github/scripts/pr-labeler.mjs` |
| `.github/workflows/pull-request-policy.yml` | `pull_request` (`main`: `opened`, `reopened`, `synchronize`, `edited`, `ready_for_review`, `labeled`, `unlabeled`), `workflow_dispatch` | Read-only validation of target branch, real linked open issue (not a PR), contributor assignment, PR template sections (`## Description`, `## Summary of Changes` / `## Implementation Details`, `## Testing & Verification`), `dependabot[bot]` boundary, and WOCS labels (when applicable). | `contents: read`, `pull-requests: read`, `issues: read` | `.github/scripts/pr-policy.mjs` |
| `.github/workflows/pull-request-label-check.yml` | `pull_request` (`main`: `opened`, `reopened`, `synchronize`, `ready_for_review`, `labeled`, `unlabeled`, `edited`), `workflow_dispatch` | Read-only WOCS label gate with bounded retry (3 attempts, 5s delay). Ensures WOCS PRs carry `wocs` and exactly one `level 1` / `level 2` / `level 3`. Non-WOCS PRs pass cleanly. | `contents: read`, `pull-requests: read`, `issues: read` | `.github/scripts/pr-label-check.mjs` |
| `.github/workflows/pull-request-summary.yml` | `workflow_run` (`CI`: `completed`) | Trusted default-branch workflow that evaluates all expected CI jobs strictly (`overallConclusion === 'success'`, exact expected job set, zero extra/duplicate jobs, all completed & passing) and updates one summary comment (`<!-- eventbuddy:pr-ci-summary:v1 -->`). Gracefully handles HTTP 403 comment write denial via `GITHUB_STEP_SUMMARY` without misreporting passing CI. | `contents: read`, `actions: read`, `pull-requests: write` | `.github/scripts/pr-summary.mjs` |

---

## 2. Supported Issue & Pull Request Commands

Commands must appear on their **own standalone line**. Commands embedded inside fenced code blocks (` ``` ` / `~~~`), blockquotes (`>`), inline code backticks, or prose sentences are ignored. Bot comments are always ignored.

### Contributor Commands (Issues Only)

| Command | Who Can Run | Behavior |
|---|---|---|
| `/claim` | Any human commenter (without arguments) | Checks that the issue is `open`, unlocked, and unassigned. For **WOCS issues** (carrying `wocs` or any `level 1\|2\|3`), verifies both `wocs` and a difficulty label are present and enforces a maximum of **3 active open WOCS assignments** per contributor across paginated results, using a 3-phase claim transaction (`wocs-assignment-intent:v1`, `addAssignees`, event-anchored provenance verification, and `wocs-auto-assignment:v1` metadata with a 6-day / 144-hour PR deadline). Non-WOCS issues may be claimed freely without WOCS quota/expiry restrictions. Posts TGW contributor WhatsApp invite on success and dispatches policy revalidation for linked open PRs. |
| `/unclaim` | Currently assigned contributor | Verifies caller is in `issue.assignees`, records durable voluntary-unclaim metadata (`wocs-voluntary-unclaim:v1`) on WOCS issues before `DELETE /assignees` so expiry recovery never emits false expiry notices, re-fetches fresh issue state to confirm removal, preserves labels, and dispatches linked PR revalidation. Never touches another assignee. |
| `/status` | Anyone | Fetches live issue/PR state and posts current state, assignees, labels, WOCS claim eligibility, and active WOCS count. |
| `/help` | Anyone | Posts available issue and PR command syntax, including WOCS 3-issue cap and 6-day PR window notes. |

### Maintainer & Mentor Commands

| Command | Context | Authorization | Behavior |
|---|---|---|---|
| `/assign @username` | Issues only | Maintainer (`admin`, `maintain`, `write` collaborator permission) or listed in `vars.CONFIRMED_MENTORS` | Checks that issue is `open`, unlocked, and **unassigned** (never overwrites an existing human assignment). Assigns `@username`, re-fetches fresh issue state, safely rolls back concurrent races, and dispatches linked PR policy revalidation. Manual assignments are never expired by `issue-assignment-expiry.yml`. |
| `/unassign @username` | Issues only | Maintainer or confirmed mentor | Removes `@username` if currently assigned, re-fetches fresh issue state to verify removal, confirms, and dispatches linked PR policy revalidation. |
| `/level 1` \| `/level 2` \| `/level 3` | Pull Requests only | Maintainer or confirmed mentor | Validates PR links an open issue assigned to the PR author, removes conflicting `level 1`/`level 2`/`level 3` labels, applies exact `wocs` and requested `level <N>`, re-fetches fresh PR state to verify final labels, confirms, and dispatches read-only `pull-request-policy.yml` and `pull-request-label-check.yml` revalidation. Never infers or auto-classifies difficulty from PR files or LOC. |

---

## 3. WOCS Expiry, Limits & Revalidation Mechanics

- **Max Active WOCS Quota**: Contributors can hold at most **3 concurrent open WOCS issues** (`MAX_ACTIVE_WOCS_ISSUES = 3`). Paginated lookup checks all open `wocs` issues for the assignee before allowing `/claim`.
- **6-Day / 144-Hour PR Window**: Automated `/claim` assignments on WOCS issues expire after **144 hours** (`ASSIGNMENT_PR_WINDOW_MS`) unless a qualifying PR referencing that issue exists. Specifically, `issue-assignment-expiry.yml` scans **all PR states** (open, draft, closed, or merged) and protects the assignment if any PR authored by the assignee links the issue via a closing keyword and has `created_at <= expires_at` (even if that PR was later closed or merged).
- **Hourly Expiry Protections**:
  - `issue-assignment-expiry.yml` checks both cached repository PRs and fresh live PR state immediately before removing assignees.
  - Manual maintainer assignments (`actor !== github-actions[bot]`) and voluntary `/unclaim` releases (`wocs-voluntary-unclaim:v1`) are permanently protected from automatic expiry.
  - Before removing an assignee, expiry persists `<!-- wocs-expiry-operation:v1 ... -->` so interrupted runs recover notifications cleanly (Case B) without duplicate comments.
  - Program labels (`wocs`, `level X`) are always preserved on the issue; only the assignee is removed.
- **No-Loop Workflow Revalidation**: Mutating automations (`pr-labeler.mjs` only when `appliedLabels.length > 0`, `/level`, `/claim`, `/unclaim`, `/assign`, `/unassign`, and expiry) dispatch read-only validation workflows (`pull-request-policy.yml` and where applicable `pull-request-label-check.yml`) via `workflow_dispatch` because `GITHUB_TOKEN` mutations do not re-trigger `pull_request` events.

---

## 4. Maintainer Permission Rules, Mentor & Reviewer Configuration

- GitHub collaborator permissions are checked via `GET /repos/{owner}/{repo}/collaborators/{username}/permission` (treating HTTP `404` as `{ permission: 'none' }`, and failing closed on transient/server errors).
- Only `admin`, `maintain`, and `write` permissions are accepted. **`triage` and `read` permissions are rejected.**
- Project Admins may optionally configure external confirmed WOCS mentors via repository variable **`CONFIRMED_MENTORS`** (comma-separated GitHub logins, e.g., `mentor1,mentor2`). No usernames are hardcoded in scripts.
- Project Admins must configure repository variable **`PR_REVIEWER`** (`Settings -> Secrets and variables -> Actions -> Variables -> PR_REVIEWER`) with the GitHub login (without `@`) of the maintainer who should automatically receive PR review requests once ready-for-review PRs open. If unset, `pull-request-intake.yml` emits an explicit `::warning::` rather than guessing an organization or fallback username.

---

## 5. Security Controls, Retries & Fail-Closed Client Hardening

- **No `pull_request_target`**: All PR validation workflows use read-only `pull_request` triggers checking out trusted PR base SHA (or default branch on `workflow_dispatch`), and privileged PR intake, assignment/review routing, label inheritance/category labeling, and CI summary workflows run via isolated `workflow_run` on the default branch (`main`) without checking out PR code or downloading PR artifacts.
- **Trusted Bot Identity**: Bot-managed comment deduplication and expiry provenance require exact `user.login === 'github-actions[bot]'`, blocking human-spoofed HTML markers and lookalike bot logins.
- **Full Commit-SHA Pinning**: Every third-party action (`actions/checkout`, `actions/setup-node`, `github/codeql-action/*`) is pinned to a verified 40-character commit SHA and maintained via `.github/dependabot.yml`.
- **Method-Aware Bounded Retries & Rate-Limit Protection**: `.github/scripts/lib/retry.mjs` retries safe `GET`/`HEAD` requests and explicitly opted-in idempotent writes (`addLabels`, `updateComment`) on `408`/`429`/`5xx`, primary rate-limit exhaustion (`X-RateLimit-Remaining: 0` waiting until `X-RateLimit-Reset`), and identifiable secondary rate-limit `403` responses (honoring `Retry-After` in full without truncation, or waiting at least 60 seconds when `Retry-After` is absent). Ordinary permission-denied `4xx` errors (`401`/`403`/`404`/`422`) are never retried, and non-idempotent `POST` creation (`createComment`) uses marker-reconciliation recovery issuing at most one recovery `POST`.
- **Repository-Wide Assignment Serialization**: `issue-commands.yml` and `issue-assignment-expiry.yml` share concurrency group `issue-commands-${{ github.repository }}` with `queue: max` and `cancel-in-progress: false` so `/claim` quota checks and hourly expiry scans never race each other.

---

## 6. Local Automation Testing & Troubleshooting

Run the automation test suite and static workflow checks locally from the repository root:

```bash
node --test .github/scripts-tests/*.test.mjs
node .github/scripts-tests/validate-workflows.mjs
```

When Dependabot updates `.github/workflows/codeql.yml`, verify the `codeql-action` version tag and 40-character commit SHA in the Workflow Inventory table above match `.github/workflows/codeql.yml` (enforced by `validate-workflows.mjs`).

### Troubleshooting Failed Automation
- **Automatic maintainer review skipped with warning**: Configure repository variable `PR_REVIEWER` (`Settings -> Secrets and variables -> Actions -> Variables`) with the maintainer's GitHub username (without `@`), ensuring that account has repository collaborator access so GitHub permits review requests.
- **`pull-request-policy` fails on linked issue**: Ensure the PR body uses a GitHub closing keyword (`Closes #N`, `Fixes #N`, or `Resolves #N`) pointing to an open **issue** (not another PR) assigned to the PR author.
- **`/assign` or `/level` rejected for a mentor**: Verify the commenter has `write`, `maintain`, or `admin` collaborator role, or add their GitHub username to repository variable `CONFIRMED_MENTORS`.
