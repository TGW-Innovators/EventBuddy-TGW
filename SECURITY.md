# Security Policy

The EventBuddy maintainers take the security of our platform and users seriously. This document outlines how to responsibly disclose suspected security vulnerabilities and what you can expect in return.

---

## 1. Supported Scope

EventBuddy is under active development and licensing review. Security updates and fixes are applied to the default branch (`main`) and active hardening branches:

| Version / Branch | Supported | Notes |
|---|---|---|
| `main` | :white_check_mark: Yes | Default branch for approved releases and security patches. |
| Legacy tags / forks | :x: No | Please update to the latest `main` revision. |

---

## 2. Reporting a Vulnerability

> [!WARNING]
> **Do NOT Report Security Vulnerabilities via Public GitHub Issues**
> Never open a public issue, discussion thread, or pull request to disclose a suspected security vulnerability. Public disclosure before a fix is prepared puts live deployments and user data at risk.

### Preferred Reporting Method: GitHub Private Vulnerability Reporting

When enabled in repository settings, security vulnerabilities should be reported via **GitHub Private Vulnerability Reporting**:

1. Navigate to the **Security** tab of the repository: `https://github.com/TGW-Innovators/EventBuddy-TGW/security`.
2. Click on **Advisories** and select **Report a vulnerability**.
3. Fill out the report form with relevant reproduction details.

> [!IMPORTANT]
> **Project Admin Verification Required**
> Having this `SECURITY.md` file in the repository does **not** automatically turn on GitHub Private Vulnerability Reporting. Its current activation status in repository settings cannot be verified via unauthenticated API checks and requires Project Admin verification under:
> `Settings -> Code security and analysis -> Private vulnerability reporting -> Enable`.

### Alternative Reporting Channel

If **Report a vulnerability** is not active under the Security tab, contact the **TGW-Innovators** repository administrators privately through direct maintainer channels without publishing exploit details publicly.

---

## 3. Architecture & Deployment Security Assumptions

- **Socket.IO & Background Workers**: Configure the same private `REDIS_URL` on every backend replica to enable the Socket.IO Redis adapter. It synchronizes room broadcasts, socket lookups, room membership changes, and registration/shortlist revocation across instances. Authenticated sockets are discoverable only through server-controlled per-user rooms, and verified identity is stored in Socket.IO's server-side socket data for remote management. Without `REDIS_URL`, the in-memory adapter remains available for single-instance development and production deployments log a warning; cross-instance synchronization is not provided. If Redis becomes unavailable after startup, the adapter can only deliver to sockets local to each process until connectivity is restored. Protect Redis with private networking, TLS, ACLs, and dedicated credentials. The AI screening queue (`backend/utils/screeningQueue.js`) remains process-local and is not made distributed by this adapter. REST endpoints and live `typing` checks continue to re-verify MongoDB state on each request.
- **No Unverified Client Identity**: Privileged API routes, announcement audience selection, and WebSocket room subscriptions rely on server-verified JWT identities (`req.user` / `socket.user`) with `isVerified === true`.

---

## 4. What to Include in a Responsible Report

To help us investigate and triage your report efficiently, please include:

- **Vulnerability Type**: (e.g., IDOR, SQL/NoSQL Injection, SSRF, Broken Authentication, Privilege Escalation).
- **Affected Component**: Specific file paths, API endpoints, or UI workflows.
- **Severity Assessment**: Your estimate of the impact and exploitability.
- **Steps to Reproduce**: A clear, step-by-step reproduction guide or safe Proof of Concept (PoC).
- **Potential Impact**: What an attacker could achieve if the vulnerability were exploited.
- **Suggested Remediation**: (Optional) Recommended code changes or security controls.

---

## 5. Response & Remediation Process

When a security report is submitted:

1. **Acknowledgment**: Maintainers will confirm receipt of the report and begin initial triage.
2. **Investigation**: Maintainers will verify the vulnerability in an isolated development environment and assess its scope.
3. **Fix Development**: A patch will be developed and tested in a private fork or advisory workspace.
4. **Disclosure & Release**: Once the fix is merged to `main`, an advisory will be published and credit will be granted to the reporter.

---

## 6. Responsible Disclosure & Recognition

We appreciate the ethical security research community. If you report a valid vulnerability following responsible disclosure guidelines, we will happily:
- Credit you in the security advisory and release notes (or respect your choice to remain anonymous).
- Provide a public letter or note of appreciation for your contribution to project safety.
