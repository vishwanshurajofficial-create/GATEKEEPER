# Roadmap

Items are grouped by horizon and marked **planned** (not implemented) or
**implemented**. Nothing here is a commitment to ship.

## Now — current supported functionality

Implemented and exercised:

- Counterfactual CI regression investigation (base vs PR revision comparison).
- Deterministic diagnosis engine with ordered rules R1–R9.
- Replay Capsule building, sealing, and independent verification
  (`gatekeeper.replay-capsule/1`).
- Simulated execution profile (`npm run investigate`, default, offline).
- Six real GATEKEEPER tools on an Omega SDK durable worker:
  `list_capsules`, `read_incident_evidence`, `diagnose_evidence`,
  `verify_capsule`, `propose_repair`, `read_workspace_file`.
- Read-only GitHub Actions connector (`src/github/`, Mission 003).
- Best-effort secret redaction (`gatekeeper-redaction/v1`), documented as not
  a guarantee.
- CI workflow: typecheck, test with coverage, SonarQube analysis via OIDC.

Not implemented:

- Live model inference / autonomous tool selection (FreePi DeepSea lane not
  verified as zero-cost; no live tool-selection run).
- Forced worker-death recovery (reported on a separate machine, not
  independently verifiable from published evidence).
- Six-hour unattended live run (launcher is local and gitignored; never
  started on the published branch).

## Next — concrete improvements (planned, not implemented)

These are the immediate contributor backlog. See `docs/maintainer/INITIAL_ISSUE_BACKLOG.md`.

- CLI usability: clearer help output and exit codes.
- Docker execution and isolation tests (run without a daemon present).
- GitHub PR integration coverage (connector eligibility and read-only tests).
- Additional workflow compatibility checks (documented limits).
- Replay Capsule compatibility and verification tests across capsule shapes.
- Deterministic diagnosis edge cases (rule ordering, repetition bounds).
- Runnable examples and documentation improvements.

All items above are **planned**; none are implemented in the current tree.

## Later — larger extensions (planned, not implemented)

- Additional languages or test runners beyond TypeScript + Vitest.
- Matrix builds and reusable GitHub Actions workflows.
- Multi-repository and scheduled investigation.
- Formal release process and published artifacts.

These are exploratory. No design or implementation exists yet.

## How to read this roadmap

"Planned" means a contributor may pick it up after review; it is not code in
this repository. "Implemented" means it exists in the tree and is exercised by
the test suite. If an item's status is unclear, ask in an issue before
starting work.
