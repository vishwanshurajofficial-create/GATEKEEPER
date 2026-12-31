# Security Policy

## Supported versions

GATEKEEPER is a pre-release, maintainer-operated project. There are no
formally released or supported versions. Report issues against the current
`main` branch of this repository.

## Reporting a vulnerability

GitHub private vulnerability reporting is **not enabled** on this repository
(there is no GitHub security advisory configuration and no `securityPolicyUrl`).
Do not open a public issue or pull request to disclose a suspected security
vulnerability.

To report a suspected vulnerability, contact the GATEKEEPER maintainers through
the project's GitHub repository and ask to arrange a private disclosure channel:

https://github.com/vishwanshurajofficial-create/GATEKEEPER

Describe the issue, the affected component, and steps to reproduce. Do not
include credentials, tokens, live secrets, or other users' personal data in the
initial report. The maintainer will work with you to establish a confidential
way to exchange the details.

## What to expect

- Your report will be acknowledged and reviewed.
- The maintainer will confirm whether the issue is reproducible and whether it
  affects the current `main` branch.
- You will be told whether a fix is planned, deferred, or declined, and why.

This project is maintained by a single individual on a voluntary basis with a
₹0 budget and no paid support. **No security-response SLA or fix timeline is
promised.** Do not expect a response within any specific period.

## Public disclosure

Please coordinate with the maintainer before publishing any disclosure. The
maintainer will credit you in the project documentation if you wish, once the
report is resolved or the maintainer decides not to act.

## Scope

In scope: the GATEKEEPER engine, Replay Capsule sealing and verification, the
GitHub Actions connector, Docker execution, and redaction of secrets in logs and
evidence artifacts.

Out of scope: issues in third-party dependencies (Omega SDK, Vitest, Node,
Docker), social engineering, and denial of service.

Redaction in GATEKEEPER (`gatekeeper-redaction/v1`) is best-effort and is not a
guarantee that every secret format is caught. Never rely on redaction to
sanitize a real credential; keep credentials out of test output in the first
place.
