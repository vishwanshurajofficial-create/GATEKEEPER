# GATEKEEPER — initial contributor issue backlog (drafts)

These are **candidate issue drafts only**. They are grounded in the current
repository (see `docs/DEVELOPMENT.md` and the linked source files) and are
intended for the first review round. Do not open them on GitHub until the
maintainer-readiness documentation PR is reviewed and merged.

Format per issue: problem statement, why it matters, exact expected behavior,
acceptance criteria, suggested testing, non-goals, difficulty and labels,
dependencies.

## Beginner (2–3)

### 1. Clarify the `investigate` CLI help output

**Problem statement.** Running `npm run investigate` with no arguments, or with
an unknown argument, prints a short usage block that does not list the available
scenarios unless `--scenarios` is passed. New contributors cannot discover the
valid scenario ids from the command itself.

**Why it matters.** The CLI is the main developer entry point (`npm run
investigate`). Self-documenting help reduces onboarding friction and repeated
questions about available scenarios.

**Exact expected behavior.** `npm run investigate` with no arguments prints a
concise usage summary followed by the list of scenario ids
(`pr-regression`, `preexisting-failure`, `intermittent-base`,
`intermittent-pr`, `environment-mismatch`, `incomplete-evidence`,
`contradictory-evidence`, `no-regression`, `base-fixed-by-pr`) and exits `0`.

**Acceptance criteria.**
- `npm run investigate` (no args) prints usage + scenario list, exit `0`.
- `npm run investigate -- --help` prints the same usage + scenario list.
- Output matches the scenarios defined in `src/execution/scenarios.ts`.

**Suggested testing.** Run the command with no args and with `--help`; capture
stdout and assert the scenario ids appear and exit code is `0`.

**Non-goals.** Do not add a full CLI framework (e.g. yargs/commander); keep the
existing minimal argument parsing.

**Difficulty and labels.** beginner — `good first issue`, `documentation`.

**Dependencies.** None.

---

### 2. Add a local coverage script matching CI

**Problem statement.** CI runs `npx vitest run --coverage --coverage.provider=v8`
(`.github/workflows/build.yml`), but the local `npm test` script is just
`vitest run` with no coverage. Contributors cannot easily reproduce the CI
coverage run locally.

**Why it matters.** Matching CI locally prevents coverage surprises in PRs and
makes the test command reproducible.

**Exact expected behavior.** A new `npm run test:coverage` script runs
`vitest run --coverage --coverage.provider=v8` and produces
`coverage/lcov.info`.

**Acceptance criteria.**
- `package.json` gains `test:coverage` = `vitest run --coverage --coverage.provider=v8`.
- `npm run test:coverage` exits `0` and creates `coverage/lcov.info`.

**Suggested testing.** Run `npm run test:coverage` and confirm `coverage/lcov.info`
exists and the command exits `0`.

**Non-goals.** Do not change CI thresholds or add coverage enforcement.

**Difficulty and labels.** beginner — `good first issue`.

**Dependencies.** `@vitest/coverage-v8` is already a devDependency.

---

### 3. Verify all README relative links resolve

**Problem statement.** The README links to `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`,
`SECURITY.md`, `SUPPORT.md`, and `docs/*.md`. A stale or broken link misleads
contributors.

**Why it matters.** Documentation links are the onboarding path; broken links
erode trust in the project.

**Exact expected behavior.** Every relative link in `README.md` resolves to an
existing file in the repository.

**Acceptance criteria.**
- A manual or scripted check confirms each `[text](path)` target exists.
- Any broken link is fixed by pointing it at the correct existing file.

**Suggested testing.** Extract all relative markdown links from `README.md` and
confirm each target path exists on disk.

**Non-goals.** Do not rewrite link text or add new links beyond fixing breaks.

**Difficulty and labels.** beginner — `documentation`.

**Dependencies.** None.

## Intermediate (3–4)

### 4. Docker acceptance path skips gracefully without a daemon

**Problem statement.** `scripts/docker-acceptance.ts` and `tests/docker/` assume a
Docker daemon. On a machine without Docker they error rather than reporting a
clean skip, which breaks local contributor flows.

**Why it matters.** Contributors without Docker (or in restricted sandboxes)
should still be able to run the non-Docker parts of the project and see a clear
"skipped" result instead of a cryptic daemon error.

**Exact expected behavior.** A preflight check detects whether the Docker daemon
is available. When it is absent, the Docker acceptance path reports
`skipped: no Docker daemon` and exits `0`; when present, it proceeds as today.

**Acceptance criteria.**
- On a host without Docker, the path reports skipped and exits `0`.
- On a host with Docker, behavior is unchanged.

**Suggested testing.** Run the acceptance entry point with Docker available and
with the Docker daemon stopped; confirm exit code and skip message in each case.

**Non-goals.** Do not make Docker required for `npm test`; do not run real
containers in the unit test suite.

**Difficulty and labels.** intermediate.

**Dependencies.** Docker (optional at runtime).

---

### 5. Encode and test the GitHub connector read-only guarantee

**Problem statement.** The README states every GitHub API operation is a `GET`
and that nothing can create, push, comment, merge, or dispatch. The code path
should be covered by an explicit, maintained test rather than only documented.

**Why it matters.** The read-only guarantee is a security property of the
connector; regressions (a `POST`/`PATCH`/`PUT` sneaking in) must be caught by
tests.

**Exact expected behavior.** A test in `tests/github/` asserts that every
request issued while building an incident has `method: "GET"`, and that no
transport helper exposes write-capable methods.

**Acceptance criteria.**
- Test passes on the current code.
- Test fails if any non-`GET` method is added to the incident-building path.

**Suggested testing.** `npm test` (the new test must pass; no live GitHub calls).

**Non-goals.** Do not make live calls to GitHub; do not add write endpoints.

**Difficulty and labels.** intermediate.

**Dependencies.** None.

---

### 6. Replay Capsule verification across shapes and tamper detection

**Problem statement.** `npm run investigate -- verify <capsule>` checks capsule
shape, recomputes the digest, and re-derives the diagnosis, but the pass and
fail cases are not covered by dedicated unit tests.

**Why it matters.** Capsule verification is the trust anchor ("anyone can
verify"). Tampered capsules must fail at least one check.

**Exact expected behavior.** Unit tests confirm: an intact capsule verifies as
valid; a capsule with a tampered `integrity.digest` fails; a capsule with an
unsupported `schemaVersion` fails.

**Acceptance criteria.**
- Tests added to `tests/capsule.test.ts` cover valid, tampered-digest, and
  wrong-schema cases.
- All tests in `tests/capsule.test.ts` pass.

**Suggested testing.** `npm test`.

**Non-goals.** Do not change the capsule schema or canonicalization algorithm.

**Difficulty and labels.** intermediate.

**Dependencies.** None.

---

### 7. Deterministic diagnosis edge cases: rule ordering and repetition bounds

**Problem statement.** The diagnosis engine rules R1–R9 are ordered and R7
requires at least 2 repetitions per revision (`MIN_REPETITIONS`). Edge cases
(rule R2 fires before R1 when environments differ; single repetition rejected)
should be explicitly tested.

**Why it matters.** "One pass against one failure is an anecdote, not
causation"; the repetition bound and rule ordering must be locked by tests.

**Exact expected behavior.** Tests confirm: a request with fewer than 2
repetitions per revision is rejected at validation; when environments differ,
R2 (`environment_mismatch`) fires before R1 (`inconclusive`); R7 does not fire
with a single repetition per revision.

**Acceptance criteria.**
- Tests added to `tests/diagnosis.test.ts` and `tests/validation.test.ts`.
- All diagnosis and validation tests pass.

**Suggested testing.** `npm test`.

**Non-goals.** Do not change the rule set or the repetition bounds.

**Difficulty and labels.** intermediate.

**Dependencies.** None.

## Advanced (2–3)

### 8. Document and test GitHub workflow compatibility limits

**Problem statement.** The connector's limits (event `pull_request` only,
conclusion `failure`/`timed_out`, workflow name `ci`, at least one Vitest job,
TypeScript + Vitest profile) are documented in `docs/DEVELOPMENT.md` but not all
are encoded with rejection-code tests.

**Why it matters.** Contributors need to know exactly what the connector
rejects and why, and the rejection codes must be stable and tested.

**Exact expected behavior.** Tests confirm unsupported inputs are rejected with
stable machine codes: `run_event_unsupported`, `run_not_failed`,
`workflow_unsupported`, `vitest_job_missing`, `pr_head_mismatch`,
`pull_request_unresolved`, `base_sha_missing`, `pr_sha_missing`,
`revisions_identical`.

**Acceptance criteria.**
- Tests in `tests/github/` cover each rejection code.
- All tests pass without live GitHub calls.

**Suggested testing.** `npm test`.

**Non-goals.** Do not add new supported event types, workflow names, or runners.

**Difficulty and labels.** advanced.

**Dependencies.** None.

---

### 9. Redaction security review and expanded pattern coverage

**Problem statement.** Redaction (`gatekeeper-redaction/v1`, `src/redact.ts`) is
documented as best-effort and not a guarantee. Its supported patterns (private
keys, AWS key IDs, GitHub tokens, OpenAI-style keys, Slack tokens, Bearer/Basic
credentials, secret-named assignments) need explicit unit tests and a
documented known-miss category.

**Why it matters.** Secrets must never reach logs, capsules, or evidence
artifacts; the redaction boundary needs tested coverage and an honest ceiling.

**Acceptance criteria.**
- Tests in `tests/redact.test.ts` cover each supported pattern with a match and
  a non-match case.
- A `shortcut:` comment in `src/redact.ts` documents the known ceiling
  (unknown/split/encoded formats may be missed) and the upgrade path.
- `npm test` passes.

**Suggested testing.** `npm test`.

**Non-goals.** Do not promise redaction is a guarantee; do not log real secrets
in tests.

**Difficulty and labels.** advanced — `security`.

**Dependencies.** None.

---

### 10. Capsule canonicalization and digest re-derivation test

**Problem statement.** `src/canonical.ts` provides canonical JSON + SHA-256
(`gatekeeper.canonical-json/v1`) that underlies capsule integrity. Its
stability across key order and the digest re-derivation path need unit tests.

**Why it matters.** Capsule integrity depends on deterministic canonicalization;
a silent change would break verification of existing capsules.

**Exact expected behavior.** Unit tests confirm canonical output is stable
regardless of input key order, and that re-deriving a capsule's `integrity.digest`
matches the stored value for an intact capsule.

**Acceptance criteria.**
- Tests added to `tests/canonical.test.ts`.
- All canonical tests pass.

**Suggested testing.** `npm test`.

**Non-goals.** Do not change the canonicalization algorithm or digest function.

**Difficulty and labels.** advanced.

**Dependencies.** None.

## Review notes for maintainers

- Cross-check each draft against open PR #2 (`docs/submission-evidence`) and the
  `feat/github-pr-ingestion` branch before opening, to avoid duplicate work.
- Mark any accepted issue with the appropriate label from the project vocabulary
  and assign only after a contributor comments asking to be assigned.
- These are drafts; edit wording during review but keep problem/expected
  behavior/acceptance criteria concrete.
