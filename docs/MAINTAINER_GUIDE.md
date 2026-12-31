# Maintainer guide

This guide is for GATEKEEPER maintainers. It covers triage, onboarding,
assignment, PR review, security review, releases, and abandoned work.

## Issue triage

1. Confirm the issue is about GATEKEEPER and within scope (TypeScript + Vitest
   counterfactual investigation, execution adapters, Docker, GitHub connector,
   Replay Capsules, documentation).
2. Apply labels from the project vocabulary:
   `bug`, `enhancement`, `documentation`, `good first issue`, `help wanted`,
   `beginner`, `intermediate`, `advanced`, plus area labels only where they
   genuinely help triage.
3. Do not duplicate labels. `good first issue` already covers beginner-level
   work; do not add a separate `beginner` label to the same issue.
4. Check for duplicates and overlap with open PRs (for example PR #2 and the
   `feat/github-pr-ingestion` branch) before accepting.
5. An issue without a clear problem statement, expected behavior, and acceptance
   criteria should be returned to the author for clarification.

## Contributor onboarding

1. Point the contributor to `CONTRIBUTING.md` (setup, commands, conventions,
   how to claim an issue, how to submit a PR).
2. Have them run `npm ci`, `npm run typecheck`, and `npm test` locally before
   starting work; all must pass.
3. Assign a `good first issue` or `help wanted` issue only after the
   contributor comments asking to be assigned.
4. Do not assign issues directly without the contributor asking first.
5. New contributors should not touch security-sensitive files
   (`src/redact.ts`, `src/canonical.ts`, `src/github/**`, `docker/`) on their
   first PR.

## Assignment and communication

- Assign one issue to one contributor at a time.
- Comment on the issue when assigning, and update it when status changes.
- If a contributor stops responding for two weeks, reopen the issue for others
  to claim (see "Incomplete or abandoned work").
- All review discussion happens on the PR or issue; do not review over private
  channels.

## PR review

1. Confirm the PR targets `main` and uses `.github/PULL_REQUEST_TEMPLATE.md`.
2. Confirm `npm ci`, `npm run typecheck`, and `npm test` pass (30 files / 344
   tests reproducible via `npm test`).
3. Confirm the PR states: what changed, related issue, how it was tested,
   security impact, compatibility impact, documentation changes, and evidence.
4. For security-sensitive files (`src/redact.ts`, `src/canonical.ts`,
   `src/github/**`, `scripts/github.ts`, `docker/`, `src/execution/docker/**`),
   require a security review before approval.
5. Never merge your own PR. A different maintainer must approve.
6. Verify no secrets, credentials, or test-count fabrications are introduced.

## Security review

- Changes touching redaction, canonical JSON, the GitHub connector, Docker
  execution, or secret handling require security review.
- Confirm no credential is logged, committed, or sealed into a capsule.
- Confirm redaction is described as best-effort and not a guarantee.
- Suspected vulnerabilities go through `SECURITY.md`, never public issues.
- No security-response SLA is promised.

## Release and evidence review

- Releases are gated on eval, simulation, workflow, and framework checks
  (`omega validate`, `npm run workflow`, `npm run framework`).
- Record trace/eval/simulation/release refs in `.omega/first-run-evidence.json`;
  never store secret values there.
- Do not copy static test counts into release notes; point to reproducible
  commands (`npm test`).
- Distinguish implemented functionality from planned roadmap items.
- Preserve existing evidence disclosures; do not upgrade claims under
  questioning.

Note: `npm run workflow` currently exits 1 with a pre-existing
"Invalid AgentSpec: $.tools: must be an array of strings" failure. This is a
known item in `docs/ROADMAP.md`; do not document it as passing.

## Handling incomplete or abandoned work

- A PR that stalls for two weeks without maintainer or contributor response is
  marked stale and closed unless a maintainer asks to keep it open.
- An assigned issue with no contributor activity for two weeks returns to the
  unassigned pool.
- Incomplete evidence (a capsule whose runs did not all complete) is counted as
  missing evidence, never as a pass (diagnosis rule R3).
- Do not delete branches or force-push; preserve all history.
