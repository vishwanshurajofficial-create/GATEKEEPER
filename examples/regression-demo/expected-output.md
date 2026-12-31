# Regression demo — expected output (illustrative)

**This output is illustrative.** It reflects the deterministic shape GATEKEEPER produces and has been validated against the simulated engine, but it has **not** been executed against a real Docker daemon in this environment. Execute `examples/regression-demo/setup.sh` then the investigate command to confirm real output.

## Setup

```bash
cd examples/regression-demo
chmod +x setup.sh
./setup.sh
source env.sh
```

## Run

```bash
npm run investigate -- \
  --repository "$GK_REPO" \
  --base "$GK_BASE" \
  --pr "$GK_PR" \
  --command "npx vitest run --reporter=json"
```

## Expected result

- Verdict: `REGRESSION_INTRODUCED` (classification `pr_regression`)
- Exit code: `1`
- Base: 2 pass / 0 fail (all repetitions pass)
- PR: 0 pass / 2 fail (all repetitions fail with 1 new failure signature)

## Example Markdown report (illustrative)

```
GATEKEEPER — Counterfactual CI Regression Investigation
================================================================
Investigation id  <sha256-derived-id>
Title             Real investigation: <base>..<pr>
Repository        /tmp/gk-regression-demo/repo
Base revision     <base-sha> (refs/heads/main)
PR revision       <pr-sha> (refs/heads/pr)
Execution mode    REAL
Adapter           docker:gatekeeper-vitest-runner:2.0.0@<sha256-digest>

Execution conditions
- command         npx vitest run --reporter=json
- profile         vitest-node22/gatekeeper-vitest-runner:2.0.0 (typescript/vitest)
- repetitions     2 per revision
- base environment   {"os":"linux","arch":"arm64","runtime":"node22.15.0+vitest3.2.4","ciProvider":"docker","container":{"reference":"gatekeeper-vitest-runner:2.0.0","digest":"sha256:<...>"}}
- pr environment     {"os":"linux","arch":"arm64","runtime":"node22.15.0+vitest3.2.4","ciProvider":"docker","container":{"reference":"gatekeeper-vitest-runner:2.0.0","digest":"sha256:<...>"}}
- equivalence        equivalent

Evidence summary (observed facts: every recorded run)
----------------------------------------------------------------
run      role  rep  outcome      exit   signatures  artifacts
base-r1  base  1    passed       0      0           3
base-r2  base  2    passed       0      0           3
pr-r1    pr    1    failed       1      1           3
pr-r2    pr    2    failed       1      1           3

Diagnosis (derived conclusion)
----------------------------------------------------------------
classification  pr_regression
verdict         REGRESSION_INTRODUCED
summary         PR regression: the base revision passed all 2 repetitions, while the PR failed all 2 repetitions with 1 failure signature(s) absent from the base.
base            2 pass / 0 fail / 0 incomplete / 0 error (of 2)
pr              0 pass / 2 fail / 0 incomplete / 0 error (of 2)
base signatures 0 distinct, 0 failure set(s)
pr signatures   1 distinct, 1 failure set(s)
rules applied:
  [not_satisfied] R2-environment-equivalence: both revisions ran with an identical execution environment
  [not_satisfied] R1-no-execution: both revisions have runs recorded
  [not_satisfied] R3-complete-repetitions: every run completed (4 runs)
  [not_satisfied] R4-failure-has-signature: every failed run carries at least one failure signature
  [not_satisfied] R5-intermittent: each revision produced one consistent outcome across its repetitions
  [not_satisfied] R6-preexisting-failure: the revisions do not fail with an identical signature set
  [satisfied]   R7-pr-regression: base passes while the PR fails all 2 repetitions with 1 new signature(s)

Replay capsule
----------------------------------------------------------------
schema          gatekeeper.replay-capsule/1
path            <out>/capsule-<id>.json
algorithm       sha256 over 11 canonical fields
integrity digest <sha256-hex>
```

## Example JSON report (illustrative)

```json
{
  "schemaVersion": "gatekeeper.report/1",
  "investigationId": "<sha256-derived-id>",
  "repository": "/tmp/gk-regression-demo/repo",
  "title": "Real investigation: <base>..<pr>",
  "baseCommit": { "repository": "...", "sha": "<base-sha>", "ref": "refs/heads/main" },
  "prCommit": { "repository": "...", "sha": "<pr-sha>", "ref": "refs/heads/pr" },
  "command": { "argv": ["npx","vitest","run","--reporter=json"], "repetitions": 2 },
  "executionMode": "real",
  "adapterId": "docker:gatekeeper-vitest-runner:2.0.0@<digest-prefix>",
  "verdict": "REGRESSION_INTRODUCED",
  "classification": "pr_regression",
  "summary": "PR regression: ...",
  "base": { "role": "base", "total": 2, "passed": 2, "failed": 0, "incomplete": 0, "errors": 0, "complete": true, "failureSignatureIds": [] },
  "pr": { "role": "pr", "total": 2, "passed": 0, "failed": 2, "incomplete": 0, "errors": 0, "complete": true, "failureSignatureIds": ["<sha256>"] },
  "runs": [
    { "runId": "base-r1", "role": "base", "commitSha": "<base-sha>", "repetition": 1, "outcome": "passed", "exitCode": 0, "durationMs": <n>, "failureSignatures": [] },
    { "runId": "pr-r1", "role": "pr", "commitSha": "<pr-sha>", "repetition": 1, "outcome": "failed", "exitCode": 1, "durationMs": <n>, "failureSignatures": [ { "id": "<sha256>", ... } ] },
    ...
  ],
  "uncertainties": [],
  "integrityDigest": "<sha256-hex>",
  "capsulePath": "<out>/capsule-<id>.json",
  "createdAt": "<iso-timestamp>"
}
```

## Verify the capsule

```bash
npm run investigate -- verify <out>/capsule-<id>.json
```

Expected:

```
Capsule: <out>/capsule-<id>.json
Valid: yes
Digest matches: yes
Diagnosis reproducible: yes
Recomputed digest: <sha256-hex>
```

Any mismatch exits non-zero.
