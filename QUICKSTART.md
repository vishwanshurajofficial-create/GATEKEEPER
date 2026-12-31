# GATEKEEPER v0.1 — Quickstart

Core promise: **"Know whether the PR broke CI — or CI was already broken."**

GATEKEEPER runs the identical test command against a base commit and a PR commit in the same pinned execution environment, captures both results, and returns a deterministic counterfactual verdict. No LLM result is ever used as evidence.

## 1. Prerequisites and installation

```bash
# From the repository root
npm ci
```

Required:
- Node.js (the repository locks a recent LTS; check `.nvmrc` or `engines` if present)
- `tsx` (dev dependency, already installed): `npx tsx`
- `docker` (real mode only) — a running Docker daemon

The default path (`npm run investigate` with `--scenario`) is **simulated**: it runs no tests, no Docker container, and no CI runner. It is useful for learning the CLI and verifying capsule integrity without Docker.

## 2. Docker requirements

Real mode (`--repository`/`--base`/`--pr`/`--command`) executes PR-controlled code only inside a hardened container:

- No host network (`--network none`)
- `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only` rootfs
- Non-root user (`1000:1000`)
- Memory, CPU, pids and tmpfs size limits
- No host Docker socket or host credentials are ever mounted into the container

Do not claim the sandbox is secure without evidence. These are mitigations, not a security guarantee.

Before running real mode, confirm Docker is reachable:

```bash
docker info >/dev/null && echo "docker OK" || echo "docker unavailable"
```

If Docker is unavailable, real mode fails fast with a clear error instead of fabricating a result.

## 3. Selecting base and PR commit SHAs

You need two distinct commits in the same local Git repository:

```bash
cd /path/to/your/repo

# Base: the last known-good commit (e.g. origin/main). Use the full 40-character SHA;
# abbreviated SHAs fail the commit-identity check.
git rev-parse origin/main    # -> 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d

# PR: the commit under investigation. Use the full 40-character SHA.
git rev-parse <pr-branch>    # -> 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c
```

The two SHAs must differ; identical revisions are rejected.

## 4. Running the real counterfactual CLI

Real mode requires `--repository`, `--base`, `--pr` and `--command` together. `--command` is split on whitespace into an argument array (no shell interpretation).

```bash
npx tsx scripts/gatekeeper.ts \
  --repository /path/to/your/repo \
  --base 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d \
  --pr 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c \
  --command "npx vitest run --reporter=json"
```

Equivalent `npm` form:

```bash
npm run investigate -- \
  --repository /path/to/your/repo \
  --base 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d \
  --pr 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c \
  --command "npx vitest run --reporter=json"
```

Optional flags with defaults:

| Flag | Default | Meaning |
|------|---------|---------|
| `--out` | `.gatekeeper/capsules` | Directory for capsule + JSON + Markdown reports |
| `--repetitions` | `2` | Runs per revision (minimum 2, maximum 10) |
| `--timeout` | `120` | Per-run timeout in seconds |
| `--image` | `gatekeeper-vitest-runner:2.0.0` | Pinned container image reference |

Example with tuned limits:

```bash
npx tsx scripts/gatekeeper.ts \
  --repository /path/to/your/repo \
  --base 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d \
  --pr 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c \
  --command "npx vitest run --reporter=json" \
  --repetitions 3 \
  --timeout 300 \
  --image gatekeeper-vitest-runner:2.0.0 \
  --out ./gatekeeper-out
```

## 5. Selecting a pinned image

Real mode resolves the image to an **immutable sha256 digest** before executing anything. A tag alone is refused — the container must be pinned by digest so both revisions run in an identical environment.

If you build your own execution image, pin it:

```bash
docker build -t gatekeeper-vitest-runner:2.0.0 -f docker/vitest-runner/Dockerfile .
# Then use --image gatekeeper-vitest-runner:2.0.0; the adapter records its sha256 digest.
```

The shipped `docker/vitest-runner/Dockerfile` pins its Node base image by digest (`@sha256:...`) and runs as a non-root user.

## 6. Setting repetitions and timeout

- `--repetitions` controls how many times the same test command runs on each revision. Two repetitions are the minimum needed to separate a regression from noise (one pass vs one failure cannot prove causation).
- `--timeout` is the per-run container timeout. A run that exceeds it is recorded as incomplete evidence, never as a pass.

## 7. Understanding the four verdicts and exit codes

Verdicts are deterministic — derived from observed runs, never from an LLM:

| Verdict | Meaning | Exit code |
|---------|---------|-----------|
| `REGRESSION_INTRODUCED` | Base passes; PR fails with a new failure signature | `1` |
| `PRE_EXISTING_FAILURE` | Base and PR both fail with the same failure signature | `2` |
| `NO_REGRESSION_DETECTED` | Both revisions pass every repetition | `0` |
| `INCONCLUSIVE` | Incomplete, inconsistent, or insufficient evidence (includes interrupted execution, environment mismatch, flaky runs) | `3` |

Exit codes let CI gate on the result:

```bash
npx tsx scripts/gatekeeper.ts ... ; echo "exit=$?"
```

## 8. Locating the reports and Replay Capsule

Each run writes three files into `--out` (default `.gatekeeper/capsules`):

- `<capsule-id>.json` — sealed Replay Capsule (evidence + diagnosis + SHA-256 integrity digest)
- `<capsule-id>.report.json` — machine-readable report
- `<capsule-id>.report.md` — human-readable Markdown report

Example paths:

```
.gatekeeper/capsules/
  capsule-db35771b6e9ddb3c5e3f14f94e860429.json
  capsule-db35771b6e9ddb3c5e3f14f94e860429.report.json
  capsule-db35771b6e9ddb3c5e3f14f94e860429.report.md
```

The Markdown report shows the verdict, both revisions' pass/fail/incomplete/error counts, the rule findings, and the capsule integrity digest.

## 9. Independently verifying capsule integrity

A capsule can be verified without re-running anything:

```bash
npx tsx scripts/gatekeeper.ts verify .gatekeeper/capsules/capsule-<id>.json
```

Verification recomputes the SHA-256 integrity digest over the sealed capsule fields and re-derives the diagnosis from the stored evidence. Any tampering (covered-field edit, digest mismatch, non-reproducible diagnosis) is reported and the command exits non-zero.

```text
Capsule: .gatekeeper/capsules/capsule-db35771b...json
Valid: yes
Digest matches: yes
Diagnosis reproducible: yes
Recomputed digest: 595e171a...
```

The JSON report also carries `integrityDigest` so a script can compare it to the capsule on disk.

## Simulated mode (no Docker)

To explore the CLI without Docker:

```bash
# List available simulated fixtures
npx tsx scripts/gatekeeper.ts scenarios

# Run a simulated investigation
npx tsx scripts/gatekeeper.ts --scenario pr-regression --out /tmp/gk-demo
```

Simulated runs return scripted fixture outcomes: no test suite, Docker container or CI runner is executed. The capsule seals and verifies identically, so you can practice the full workflow offline.

## Zero-cost rules

No paid APIs, no mandatory SaaS backend, no paid inference, no cloud deployment, no new subscriptions. Local Docker, Node and existing open-source dependencies only.
