# Development guide

This document explains how GATEKEEPER works, so contributors can reason about it
accurately. It describes the actual implementation, not aspirations.

## What GATEKEEPER does

GATEKEEPER answers one question about a failed pull request: **did this PR
introduce the failure, or was the failure already present in the base
revision?** It executes the same test command against both revisions under
equivalent conditions and produces a Replay Capsule that anyone can verify
independently.

## Supported scope

- Language: TypeScript only.
- Test runner: Vitest only.
- Execution profiles: simulated (default) and real (Docker container).
- GitHub integration: read-only, `pull_request` events, workflow named `ci`,
  one Vitest job, TypeScript + Vitest profile.

No claim is made for anything else.

## Core workflow

1. A request identifies a repository, a base commit, and a PR commit, plus an
   execution profile (command, repetitions, container).
2. The orchestrator (`src/orchestrator.ts`) validates the request, describes
   both execution environments, and checks that they are equivalent.
3. If environments are equivalent, the same command runs against the base and
   PR revisions, each repeated `repetitions` times (minimum 2, maximum 10).
4. Each run's output is redacted, failure signatures are derived, and evidence
   artifacts are sealed with SHA-256.
5. The deterministic rule engine (`src/diagnosis.ts`, rules R1–R9) classifies
   the result: `pr_regression`, `preexisting_failure`, `intermittent`,
   `environment_mismatch`, `inconclusive`, or `no_regression`.
6. `src/capsule.ts` builds and seals a Replay Capsule; `verify` independently
   re-checks the shape, recomputes the integrity digest, and re-derives the
   diagnosis.

## Deterministic diagnosis

`src/diagnosis.ts` is pure: no I/O, no clock, no randomness. The same evidence
always yields the same diagnosis.

Rules are evaluated in order (R2, R1, R3, R4, R5, R6, R7, R8, R9). The first
rule that fires decides; every checked rule is recorded with its verdict so the
explanation shows exactly which observations produced the result. There are no
confidence percentages.

A single pass against a single failure can never be reported as causation: the
minimum repetition count (2 per revision) is enforced at validation.

## Execution adapters

The execution seam is `src/execution/adapter.ts` (`ExecutionAdapter`).

### Simulated adapter (`src/execution/simulated.ts`)

The default for `npm run investigate`. Returns scripted fixture outcomes:
- Does not run Vitest.
- Does not run Docker.
- Does not run a GitHub Actions runner.
- Uses a fixed clock (`2026-01-01T00:00:00.000Z`), so the same scenario always
  produces byte-identical capsule content and the same integrity digest.

Labelled `simulated`. Never present a simulated run as real execution.

### Real Docker adapter (`src/execution/docker/`)

Mission 002. Runs Vitest inside a hardened, unprivileged container
(uid 1000) built from `docker/vitest-runner/Dockerfile`:
- Base image `node:22.15.0-bookworm-slim` pinned by digest, not tag.
- Dependency tree installed once at build time from the committed lockfile
  (`npm ci --ignore-scripts --no-audit --no-fund`).
- Repository snapshot mounted read-only; copied into a private 0700 work root
  inside the container.
- Runs as uid 1000 (`node` user), never root.
- Image tag `gatekeeper-vitest-runner:2.0.0` is a lookup key, never an
  identity; the adapter resolves it to an immutable `sha256:` digest at run
  time and fails if it cannot resolve.

Real execution executes the actual fixture test suite and produces real exit
codes and failure signatures.

## Docker execution and isolation

`scripts/docker-acceptance.ts` (Mission 002 acceptance) performs one
consolidated operation: preflight, validate the reviewed Dockerfile pins a
base-image digest, confirm the digest resolves, build the execution image,
inspect and record the immutable id, create two fixture commits, extract both
snapshots with `git archive`, run four hardened containers (base x2, PR x2),
collect results, run the unchanged diagnosis engine, seal and verify the
capsule, and print one acceptance report.

Untrusted repository code only ever runs inside a hardened container. The host
performs non-executing inspection only (`git archive`, `tar` listing, `docker`
CLI).

## GitHub integration (Mission 003)

`src/github/` is a read-only connector that turns a failed GitHub Actions
pull-request run into the same `InvestigationRequest` the engine consumes.

### Read-only guarantee

Every API operation is a `GET`. There is no code path that can create a branch,
push a commit, comment on a pull request, merge, modify a workflow, or dispatch
an Actions run:

- List failed PR runs: `GET /repos/{owner}/{repo}/actions/runs?event=pull_request&status=failure`
- Run metadata: `GET /repos/{owner}/{repo}/actions/runs/{id}`
- Jobs: `GET /repos/{owner}/{repo}/actions/runs/{id}/jobs`
- Pull request: `GET /repos/{owner}/{repo}/pulls/{number}`
- Job log: `GET /repos/{owner}/{repo}/actions/jobs/{jobId}/logs`

A test asserts every request issued while building an incident has
`method: "GET"`.

### Authentication

A credential provider is injected; the connector never reads a token itself and
never stores one. `envCredentialProvider()` reads the first non-empty of
`GATEKEEPER_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` at call time, with
`GATEKEEPER_GITHUB_TOKEN` winning. With no token the connector makes anonymous
read-only calls, which succeed only for public repositories. No token reaches a
container, capsule, evidence artifact, or log line.

### Incident eligibility

`assessIncident()` reports every check it made, including skipped ones. All
checks must pass; each failure maps to a stable machine code
(`run_event_unsupported`, `run_not_failed`, `vitest_job_missing`, etc.). A run
whose PR association is missing or stale produces no incident, not a partial
one.

### Limitations

- Live use against one repository so far; otherwise exercised against a
  scripted fixture.
- TypeScript + Vitest, one workflow named `ci`. No matrix expansion, no
  reusable workflows, no other runner or language.
- `explain` stops at the `InvestigationRequest` boundary and refuses to
  execute it (`review-only:no-execution`).
- A GitHub run and a local Docker replay are different environments; the
  capsule reports the container digest it actually used.

## Replay Capsules

A capsule is versioned `gatekeeper.replay-capsule/1`. Its `integrity.digest` is
SHA-256 over the canonical JSON of these top-level fields, in a fixed order:
`schemaVersion`, `capsuleId`, `createdAt`, `executionMode`,
`investigation`, `executionProfile`, `environments`, `command`, `evidence`,
`diagnosis`, `redactionPolicy`. The `integrity` object itself is excluded so it
can carry its own digest.

`npm run investigate -- verify <capsule>` independently checks:
1. Field shape and schema version.
2. Recomputed digest.
3. Whether the stored diagnosis is what the current rules derive from the
   stored evidence.

A tampered capsule fails at least one check.

Evidence artifacts hold redacted inline content and its SHA-256, so the capsule
is self-contained. Raw source code is never collected.

## Simulated vs real execution — what contributors must not assume

- A simulated run does not execute Vitest, Docker, or GitHub. It returns
  scripted fixture outcomes.
- `npm run investigate` without a container profile is simulated.
- A capsule's `executionMode` field states whether it was `simulated` or
  `real`; read that field before citing a result as evidence.
- The diagnosis engine never infers root cause from logs; logs are evidence for
  a human, and only Docker replay produces a diagnosis.
- A GitHub run and a Docker replay are different environments; the capsule does
  not claim to reproduce GitHub's runner.
- Redaction is best-effort and not a guarantee.
