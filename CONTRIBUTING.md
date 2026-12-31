# Contributing to GATEKEEPER

Thank you for considering a contribution to GATEKEEPER. This guide covers how to set up, verify, and submit changes.

## Supported platforms and prerequisites

- **macOS** is the primary development and test platform.
- **Linux** is supported where Node.js and Docker are available (CI runs on `ubuntu-latest`).
- **Node.js v24** (CI uses Node 24). The project is an ES module (`"type": "module"`).
- **npm** (bundled with Node). Install from the committed `package-lock.json` with `npm ci`.
- **Docker** is only required for the real Docker execution profile and the Mission 002 acceptance script. It is optional for the default simulated profile.
- The **`omega` CLI** (v1.0.1) is required for `npm run validate`, `npm run workflow`, and `npm run framework`.

No secrets or API keys are required to run the default simulated profile.

## Installation and setup

```bash
git clone https://github.com/vishwanshurajofficial-create/GATEKEEPER.git
cd GATEKEEPER
npm ci
```

`npm ci` installs exact versions from `package-lock.json`. CI runs it with `--ignore-scripts`, so no dependency lifecycle scripts run.

## Verified commands (run at the repository root)

| Purpose | Command | Observed result |
|---|---|---|
| Install dependencies | `npm ci` | 58 packages, 0 vulnerabilities |
| Typecheck | `npm run typecheck` | `tsc --noEmit`, exit 0 |
| Run tests | `npm test` | `vitest run`, 30 files / 344 passed, exit 0 |
| Investigate (simulated, default) | `npm run investigate` | No Docker, no network, fixed clock |
| Investigate a scenario | `npm run investigate -- --scenario no-regression --out .gatekeeper/capsules` | |
| Verify a capsule | `npm run investigate -- verify .gatekeeper/capsules/<file>.json` | Independent digest + diagnosis re-check |
| GitHub connector (read-only) | `npm run github -- list --repo owner/name` | Anonymous for public repos; token for private |
| Omega validate | `npm run validate` | `unresolvedTools: []`, exit 0 |
| Omega framework | `npm run framework` | exit 0 |
| Scaffold check | `npm run check:scaffold` | No blocking markers, exit 0 |
| Omega workflow | `npm run workflow` | **Known pre-existing failure** — see docs/ROADMAP.md |

Do not hardcode test counts in documentation; the reproducible source of truth is `npm test`.

## Architecture and source directories

- `src/` — engine: domain model (`domain.ts`), validation (`validate.ts`), canonical JSON + SHA-256 (`canonical.ts`), best-effort redaction (`redact.ts`), failure signatures (`signature.ts`), deterministic diagnosis rules R1–R9 (`diagnosis.ts`), orchestrator (`orchestrator.ts`), Replay Capsule builder/verifier (`capsule.ts`), rendering (`render.ts`).
- `src/execution/` — the execution seam: `adapter.ts` (`ExecutionAdapter` interface), `simulated.ts` (deterministic fixture adapter, the default), `docker/` (hardened container adapter), `environment.ts`, `scenarios.ts`.
- `src/github/` — read-only GitHub Actions connector (Mission 003): incident assessment, log retrieval, image profile resolution, pipeline. Every API operation is a `GET`; nothing can create, push, comment, merge, or dispatch.
- `scripts/` — entry points: `gatekeeper.ts` (`investigate`), `github.ts`, `docker-acceptance.ts`, `check-scaffold.ts`, omega probes.
- `tests/` — unit, integration, and Docker acceptance tests (30 files).
- `fixtures/vitest-basic/` — TypeScript + Vitest fixture used by simulated and Docker execution.
- `capsules/` — sealed Replay Capsules (evidence, not source).
- `.github/workflows/build.yml` — CI: typecheck, test with coverage, SonarQube analysis via OIDC (no stored token).
- `omega.agent.json`, `omega.workflow.json`, `omega.capabilities.json`, `omega.blueprint.json`, `omega.eval.json`, `omega.simulation.json` — Omega agent spec, workflow, capabilities, and proofs.

### Simulated vs real execution

`npm run investigate` uses the **simulated** adapter by default: scripted fixture outcomes, a fixed clock, no Docker, no network, and no Vitest run. It is deterministic and offline.

**Real** execution requires the Docker image `gatekeeper-vitest-runner:2.0.0` and runs Vitest inside a hardened, unprivileged container (uid 1000, read-only repo snapshot). The image is pinned by base-image digest, not tag.

Never present a simulated run as a real one. Simulated runs return scripted fixture outcomes; real runs execute the fixture test suite in Docker.

## Branch and commit conventions

- Branch from `main`.
- Branch names: `chore/...`, `feat/...`, `fix/...`, `docs/...`.
- Commits follow conventional commits: `type(scope): subject` (for example `docs(readme): ...`, `fix: ...`).
- Keep commits small and focused. Do not force push or rewrite shared history.

## How to claim an issue

1. Find an issue labeled `good first issue` (beginner) or `help wanted` with no assignee.
2. Comment on the issue to ask to be assigned. Do not start work before a maintainer assigns it.
3. Work in your own fork or branch; do not push directly to `main`.

## Preparing and submitting a PR

1. Create a branch from `main`.
2. Make your change, including tests and documentation where applicable.
3. Run `npm ci`, `npm run typecheck`, and `npm test`; all must pass.
4. Open a PR against `main` using `.github/PULL_REQUEST_TEMPLATE.md`.
5. The PR must state: what changed, the related issue, how it was tested, security impact, compatibility impact, documentation changes, and evidence supporting the result.
6. A maintainer reviews the PR. Do not merge your own PR.

## Testing expectations

- New non-trivial logic must be covered by tests.
- `npm test` must pass before a PR is reviewable.
- Deterministic diagnosis rules (R1–R9) are pure: same evidence, same diagnosis, no clock or randomness.

## Security-sensitive changes

Changes to `src/redact.ts`, `src/canonical.ts`, `src/github/**`, `scripts/github.ts`, `docker/`, or `src/execution/docker/**` require security review. Never log, commit, or seal secrets or tokens into a capsule. Redaction is best-effort and **not a guarantee**. Disclose suspected vulnerabilities through the route in `SECURITY.md`, never in a public issue or PR.

## AI-assisted contributions

- If you use an AI tool to generate or modify code, disclose it in the PR (which tool, which role).
- You remain responsible for every line you submit: review, test, and understand it before proposing.
- Do not fabricate evidence, test results, or supported features.

## Code of conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
