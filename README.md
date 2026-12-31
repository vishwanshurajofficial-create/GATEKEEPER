# GATEKEEPER

GATEKEEPER is a deterministic counterfactual CI investigation tool that determines whether a pull request introduced a test failure or inherited it from the base revision.

## New to GATEKEEPER?

Newcomers can follow [QUICKSTART.md](QUICKSTART.md) to install the project, run their first counterfactual investigation, and independently verify a Replay Capsule. For development setup, coding conventions, testing requirements, and pull request guidelines, see [CONTRIBUTING.md](CONTRIBUTING.md).

## What GATEKEEPER does

GATEKEEPER answers one question about a failed pull request: did this PR introduce the failure, or was the failure already present in the base revision? It executes the same test command against both revisions under equivalent conditions and produces a Replay Capsule that anyone can verify independently.

## The problem it solves

A failed CI run on a pull request does not tell you whether the PR caused the failure or whether the base revision was already broken. GATEKEEPER runs the same test command against the base revision and the PR revision, compares the results with a deterministic rule engine, and seals the comparison in a verifiable Replay Capsule.

## Quickstart and installation

```bash
git clone https://github.com/vishwanshurajofficial-create/GATEKEEPER.git
cd GATEKEEPER
npm ci
```

`npm ci` installs exact versions from the committed `package-lock.json`.

After installation, follow [QUICKSTART.md](QUICKSTART.md) for your first successful run. For development setup, conventions, testing requirements, and PR guidelines, see [CONTRIBUTING.md](CONTRIBUTING.md). For technical architecture and implementation details, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Core workflow

1. A request identifies a repository, a base commit, and a PR commit, plus an execution profile (test command, repetitions, container).
2. The orchestrator validates the request, describes both execution environments, and checks that they are equivalent.
3. The same command runs against base and PR, each repeated at least twice (minimum 2, maximum 10).
4. Output is redacted, failure signatures are derived, and evidence artifacts are sealed with SHA-256.
5. The deterministic diagnosis engine (rules R1–R9) classifies the result: `pr_regression`, `preexisting_failure`, `intermittent`, `environment_mismatch`, `inconclusive`, or `no_regression`.
6. A Replay Capsule is sealed; `verify` independently re-checks its shape, recomputes its integrity digest, and re-derives the diagnosis.

## Supported platforms and execution profiles

- **macOS** is the primary development platform; Linux is supported where Node and Docker are available (CI runs on `ubuntu-latest`, Node 24).
- **Language:** TypeScript only. **Test runner:** Vitest only.
- **Execution profiles:**
  - **simulated** (default): scripted fixture outcomes, fixed clock, no Docker, no network, no Vitest run. Offline and deterministic.
  - **real**: runs Vitest inside a hardened, unprivileged Docker container (`gatekeeper-vitest-runner:2.0.0`, base image pinned by digest).

Never present a simulated run as real execution. A capsule's `executionMode` field states whether it was `simulated` or `real`.

## Verified commands (run at the repository root)

| Purpose | Command |
|---|---|
| Install dependencies | `npm ci` |
| Typecheck | `npm run typecheck` |
| Run tests | `npm test` |
| Investigate (simulated, default) | `npm run investigate` |
| Investigate a scenario | `npm run investigate -- --scenario no-regression --out .gatekeeper/capsules` |
| Verify a capsule | `npm run investigate -- verify .gatekeeper/capsules/<file>.json` |
| GitHub metadata connector (read-only, GET only) | `npm run github -- list --repo owner/name` |
| Omega validate | `npm run validate` |
| Omega framework | `npm run framework` |
| Scaffold check | `npm run check:scaffold` |

Do not hardcode test counts in documentation; the reproducible source of truth is `npm test`.

GitHub functionality is split into two parts:

- **GitHub metadata connector (read-only):** `npm run github` makes `GET`-only calls to the GitHub API (public repos anonymously; private repos with a token). It cannot create branches, push commits, comment, merge, or dispatch Actions runs.
- **GitHub PR ingestion:** resolves pull request metadata (base and head SHAs), fetches both revisions into an isolated temporary clone, and runs the same counterfactual investigation inside the hardened Docker environment. This is exercised through `npm run investigate -- --github-pr OWNER/REPO#NUMBER --command <test command>`.

## Contributing (ECWoC 2027 & Open Source)

New to GATEKEEPER? Start with [QUICKSTART.md](QUICKSTART.md) to set up the project, run your first investigation, and independently verify a Replay Capsule.

Before contributing, read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, coding conventions, testing requirements, and pull request guidelines.

### Find an issue to work on

We welcome contributions from beginners and experienced developers. Choose an open issue that matches your experience:

- **Beginner:** [Good first issues](https://github.com/vishwanshurajofficial-create/GATEKEEPER/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
- **Intermediate:** [Intermediate issues](https://github.com/vishwanshurajofficial-create/GATEKEEPER/issues?q=is%3Aissue+is%3Aopen+label%3Aintermediate)
- **Advanced:** [Advanced issues](https://github.com/vishwanshurajofficial-create/GATEKEEPER/issues?q=is%3Aissue+is%3Aopen+label%3Aadvanced)

Read the issue description and acceptance criteria before starting. Follow CONTRIBUTING.md to express interest and coordinate with maintainers.

Have an idea or found an issue that is not listed? Open a GitHub issue with a clear problem description and reproducible evidence.

All contributions must satisfy the repository's tests and review requirements.

## Replay Capsule verification

Capsules live in `.gatekeeper/capsules/` and are versioned `gatekeeper.replay-capsule/1`. Each capsule's `integrity.digest` is SHA-256 over the canonical JSON of its top-level fields (the `integrity` object itself is excluded).

```bash
npm run investigate -- verify .gatekeeper/capsules/capsule-<id>.json
```

Verification independently checks:

1. Field shape and schema version.
2. The recomputed digest.
3. Whether the stored diagnosis is what the current rules derive from the stored evidence.

A tampered capsule fails at least one check. Evidence artifacts hold redacted inline content and its SHA-256; raw source code is never collected.

## Current limitations

- Simulated execution does not run Vitest, Docker, or GitHub. It returns scripted fixture outcomes.
- Real execution requires a supported Docker environment; without Docker, real-mode investigation fails fast instead of fabricating a result.
- Redaction (`gatekeeper-redaction/v1`) is best-effort and is not a guarantee that every secret format is caught. Never rely on it to sanitize a real credential; keep credentials out of test output in the first place.
- Autonomous repair and autonomous tool selection are not demonstrated by the published execution path.
- The GitHub connector is read-only (`GET` only), supports TypeScript + Vitest with one workflow named `ci`, and has been exercised live against one repository; the rest is scripted-fixtures tested.
- Unsupported workflows or execution profiles must not be presented as verified.

## What is implemented vs planned

**Implemented** (in the tree, exercised by `npm test`): the engine, diagnosis rules, capsule sealing and verification, simulated execution, real Docker execution, the six GATEKEEPER tools, best-effort redaction, GitHub PR ingestion, and the CI workflow.

**Planned** (not implemented): CLI usability improvements, Docker acceptance behavior without a daemon, expanded GitHub workflow compatibility and rejection-code coverage, extended redaction testing, additional diagnosis edge cases, Replay Capsule compatibility tests, and runnable examples.

See [docs/ROADMAP.md](docs/ROADMAP.md) and [docs/maintainer/INITIAL_ISSUE_BACKLOG.md](docs/maintainer/INITIAL_ISSUE_BACKLOG.md).

## Documentation links

- [Contributing](CONTRIBUTING.md) — setup, commands, conventions, how to claim an issue and submit a PR.
- [Code of conduct](CODE_OF_CONDUCT.md) — Contributor Covenant 2.1.
- [Security](SECURITY.md) — responsible vulnerability reporting. GitHub private vulnerability reporting is not enabled on this repository.
- [Support](SUPPORT.md) — where to report bugs, ask questions, and request help.
- [Development](docs/DEVELOPMENT.md) — architecture, adapters, Docker, GitHub integration, Replay Capsules, simulated vs real.
- [Roadmap](docs/ROADMAP.md) — Now / Next / Later, planned vs implemented.
- [Maintainer guide](docs/MAINTAINER_GUIDE.md) — triage, onboarding, PR review, security review, releases.

## License

Apache License 2.0. See [LICENSE](LICENSE).

The Ponytail coding skill under `.agents/skills/ponytail/` is third-party material from [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) and carries its own MIT license in `.agents/skills/ponytail/LICENSE`; Apache-2.0 above does not replace it.

## AI tools used

AI-assisted tools were used during GATEKEEPER development, integration, and testing. They are development tools and are not required dependencies of the application.

| Tool | Role | Runtime inference? |
|---|---|---|
| OpenCode | AI-assisted coding environment for implementation, testing, and repository maintenance | No |
| Tirion | Agent orchestration and supported-repair delegate integration through Omega | Tirion is used in the GATEKEEPER development workflow and configured through Omega as a supported-repair delegate. The published GATEKEEPER runtime does not invoke autonomous repair through Tirion. |
| Ollama — Qwen3 1.7B | Local model inference during the separately documented Mission 026 experiment | Yes, during that experiment; not part of the default execution path |

No AI tool was used to fabricate evidence, generate false tool traces, or simulate recovery results.

Ollama was used for the separate Mission 026 local inference experiment. It is not a required application dependency and is not invoked by the published application.
