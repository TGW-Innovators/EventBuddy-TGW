# Project Governance

This document describes the governance model, decision-making processes, and maintenance roles for the **EventBuddy** project.

---

## 1. Governance Principles

The EventBuddy project is governed by the following core principles:
- **Transparency**: Architectural decisions, feature roadmaps, and bug discussions occur openly in repository issues, pull requests, and GitHub Discussions.
- **Fair Meritocracy**: Active, consistent, and constructive contributors earn trust, increased responsibility, and maintainer rights.
- **Safety & Stability**: Breaking changes, security mitigations, and database schema updates require rigorous review and consensus.

---

## 2. Roles and Responsibilities

The project recognizes three tiers of roles:

### A. Project Administrators (Owners)
- **Scope**: Repository owners and steering administrators (**TGW-Innovators**).
- **Responsibilities**:
  - Maintain repository settings, secrets, and branch protection rules.
  - Approve legal decisions, including formal release licensing (MIT).
  - Designate Code of Conduct and security contacts.
  - Oversee overall project vision and major milestones.
  - Manage appointment of new project maintainers.

### B. Maintainers
- **Scope**: Trusted long-term contributors with write access to the repository.
- **Responsibilities**:
  - Review and merge pull requests according to coding standards and test requirements.
  - Triage incoming bug reports and feature requests.
  - Assign issues to contributors participating in open-source programs such as **Winter of Code Social (WOCS)**.
  - Coordinate security disclosures and prepare patches.
  - Maintain CI/CD pipelines, automated tests, and documentation.

### C. Contributors
- **Scope**: Anyone who contributes code, tests, documentation, design, or issue feedback.
- **Responsibilities**:
  - Follow the [Code of Conduct](CODE_OF_CONDUCT.md) and [Contributing Guide](CONTRIBUTING.md).
  - Claim or obtain assignment on an open issue (`/claim`) before beginning work on tasks.
  - Submit tested pull requests with clear documentation.

---

## 3. Decision-Making Process

### Consensus-Seeking Model
Most day-to-day decisions (bug fixes, test improvements, minor enhancements) are resolved through standard pull request reviews. At least one maintainer approval is required before merging.

### Significant Architectural Decisions (RFCs)
For large-scale modifications—such as adding a new external service, altering authentication architecture, or restructuring database models:
1. Open a discussion or issue titled `RFC: <Proposed Change>`.
2. Detail the motivation, alternatives considered, backwards-compatibility impact, and migration plan.
3. Allow community review for at least 5 business days.
4. Decision is finalized with approval from the Project Administrators.

---

## 4. Release Process

Releases follow semantic versioning (`MAJOR.MINOR.PATCH`):
- **Patch releases** (`1.0.x`): Backward-compatible bug fixes and security patches.
- **Minor releases** (`1.x.0`): New backward-compatible features and enhancements.
- **Major releases** (`x.0.0`): Incompatible API or database changes.

All releases must pass continuous integration checks on the `main` branch before tagging.
