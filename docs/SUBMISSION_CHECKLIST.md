# GATEKEEPER — final submission checklist

Honest status for every mandatory deliverable. A box is ticked only when the artifact exists in the
repository **and** was verified by a command whose output is cited.

## Release decision

The submission ships on verified offline evidence. No live inference call was made and no charge was
incurred. Four statements, kept separate so none of them absorbs the others:

- The deterministic offline provider **did** dispatch real GATEKEEPER tools.
- The real tool handlers **did** return actual capsule and incident evidence.
- Live DeepSeek autonomous tool selection **remains unverified**.
- No six-hour live run was completed.

Runtime dispatch is proven. Live model autonomy is not. The difference is stated in this file, in
`docs/DEMO.md` and in `docs/EVIDENCE_INDEX.md`, and it is not to be upgraded under questioning.

## Deliverables

| # | Deliverable | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Real GitHub PR regression demonstrated | **Done** | `capsules/capsule-a3e7589f609e6a6aeca06370928872aa.json` — `pr_regression`, repo `gatekeeper-vitest-demo`, PR #1 |
| 2 | Docker counterfactual investigation | **Done** | All 8 capsules have `executionMode: real`; each verifies `Valid: yes` / `Digest matches: yes` / `Diagnosis reproducible: yes`. 3 classify `pr_regression`, 5 `inconclusive` on incomplete evidence |
| 3 | Evidence-backed diagnosis | **Done** | `src/diagnosis.ts` pure rule engine R1–R9; incomplete repetitions counted as missing evidence, never passes |
| 4 | Human-reviewed repair | **Done** | Repair published to `demo/intentional-discount-regression`, confirmed green in GitHub Actions (4/4 tests). `propose_repair` proposes only and never applies |
| 5 | SonarQube quality gate | **Done** | `.github/workflows/build.yml`, Secretless OIDC. Gate **passed on the merged release** `8d6b6c2`: CI run `50789483556` success, all six conditions OK, new-code coverage 84.7% |
| 6 | Three-minute demonstration script | **Done** | `docs/DEMO.md` |
| 7 | Architecture diagram | **Done** | `docs/ARCHITECTURE.md` |
| 8 | Updated README | **Done** | README status section corrected from "no live investigation" to the measured state |
| 9 | Public repository | **Done** | `github.com/vishwanshurajofficial-create/GATEKEEPER`, visibility `PUBLIC`, Apache-2.0 |
| 10 | Six real tools on an SDK durable worker | **Done** | `tools.ts` (6 tools), `worker.ts` (SDK stack), `tests/tools.test.ts`, `tests/worker.test.ts`; scaffold guard clean |
| 11 | Runtime actually dispatches those tools | **Done (offline)** | `scripts/omega-offline-orchestration.ts` — run `durable_run_9142aa7a-…` `succeeded`, 5 checkpoints, 2 dispatches returning 8 capsules and 4 recorded runs |
| 12 | Live DeepSeek choosing those tools | **Not done — deliberate** | Runtime dispatch is proven (#11), but **live DeepSeek autonomous tool selection is unverified**. The one smoke run declared no tools and made zero tool calls |
| 13 | Six-hour unattended run | **Not done — deliberate** | Launcher prepared in `.local/six-hour/launch.sh` (gitignored, local-only; not in the repository) and idle. **No six-hour live run was completed** |
| 14 | Pull-the-plug / worker-death recovery | **Not done** | Never observed. Graceful pause/resume *is* proven; forced worker-death recovery is not. Depends on #13 |
| 15 | Feedback form | **Blocked** | The form URL is not present anywhere in this repository. Only the organiser can supply it. |
| 16 | Evidence index | **Done** | `docs/EVIDENCE_INDEX.md` — every run ID, capsule digest and verification result, plus the four open gaps and why no live inference was run |

## Verification commands and their last observed results

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | exit **0** |
| `npx vitest run` | **344 passed / 0 failed**, 30 files |
| `npx omega validate --spec omega.agent.json --json` | exit **0**, `unresolvedTools: []`, `unresolvedSkills: []` |
| `npx omega workflow validate omega.workflow.json --json` | exit **0**, `ok: true`, `issues: []` |
| `npx omega framework check .omega/framework/gatekeeper/omega.framework.json --json` | exit **0**, `passed: true`, 0 errors, 0 warnings (after regenerating a stale bundle) |
| `npx tsx scripts/check-scaffold.ts` | `No blocking scaffold tool markers found.` |
| `npx tsx scripts/omega-offline-orchestration.ts` | `succeeded`, 5 checkpoints, 2 tool dispatches |
| `npm run investigate -- verify` (all 8 capsules) | every capsule: valid, digest matches, diagnosis reproducible |
| `scripts/omega-probe.sh` guard with no credential | exit **2**, refuses to run against a fallback |

## The two open blockers

**1. Live DeepSeek tool selection (#12) is unproven.** The credential path works — the one-cycle smoke run
reached the gateway and `durable_run_eea29802-0b32-448f-ab37-5743f27c42a4` is `succeeded` per `omega runs
get`. But that run declared no tools and made zero tool calls, so nothing shows the live model choosing a
GATEKEEPER tool. One bounded cycle through `scripts/omega-tools-live.ts` would settle it.

**2. The FreePi free lane excludes the only route this project can use (#13).** Freepi states that the
free unlimited DeepSeek lane covers signed-in CLI and Desktop users only, and that the Inference API is not
on that lane. The remaining daily allowance cannot be read from here, so neither the probe nor the six-hour run
starts. Both are prepared; neither is running.

## What is deliberately not claimed

- Six hours of unattended operation (#13).
- Forced worker-death or pull-the-plug recovery (#14). Graceful pause/resume *is* proven and is reported
  separately.
- Exactly-once execution, or mid-agent-step checkpoint continuation.
- Live model inference in the demonstration path, or live tool selection (#12).

Each of those is listed as not done above rather than described in the future tense.

## Evidence index

| Artifact | Identifier |
| --- | --- |
| Live GitHub PR regression capsule | `capsule-a3e7589f609e6a6aeca06370928872aa` · digest `1fc03ac5…dfe59e` · repo `gatekeeper-vitest-demo` |
| Durable run, offline orchestration | `durable_run_9142aa7a-e6a7-4e03-809e-97a2a71fe8cc` · `succeeded` · 5 checkpoints |
| Durable run, durable queue proof | `durable_run_85208c54` · `succeeded` |
| Durable run, live smoke (no tool calls) | `durable_run_eea29802-0b32-448f-ab37-5743f27c42a4` · `succeeded` |
| Capsule read by the orchestration proof | `capsule-1898b2248530e68ab82fcb7bdaa5736e` · 4 recorded runs |
| Commits, Mission 010 | `35434a1`, `e6ecbe5`, `b5d2351`, `3b7bc30` |

Capsule digests are the `integrity.digest` values; each is re-derivable with
`npm run investigate -- verify <capsule>`.

## Risk register

| # | Risk | Impact | Mitigation |
| --- | --- | --- | --- |
| R1 | Live model has never chosen a tool | Demo could imply live autonomy | Every doc states the offline/deterministic distinction; the demo script has an explicit line for judges |
| R2 | FreePi cost boundary unknown | Six-hour run cannot start | Launcher prepared and blocked; no live call made without a confirmed zero-cost answer |
| R3 | `MAX_TURNS=40` never exercised live | A runaway tool loop would be unbounded in practice | Worker timeout (1800 s) and bounded waits already cap damage; unproven for loops |
| R4 | Seven of eight capsules are fixture replays | "Eight capsules" could read as eight live incidents | README, DEMO and checklist all name exactly one live GitHub capsule |
| R5 | Forced worker-death recovery never observed | "Durable" could be overclaimed | Pause/resume reported separately from recovery; both named explicitly |
| R6 | Single live repository | Connector generality unproven | Stated as a limitation in README; one repository, one workflow, TypeScript + Vitest only |
| R7 | Line coverage reads low: **73.9% whole-project** (504 of 2278 lines uncovered) — distinct from SonarQube's **84.7% new-code coverage**, the metric the gate enforces | Judges may confuse the two figures or read either as untested | 344 tests exercise behaviour directly; whole-project coverage is dragged down by the Docker-gated adapter layer, which needs a live daemon to reach |
| R8 | Feedback form URL absent | Deliverable #15 cannot be completed by me | Only the organiser can supply it; listed as blocked, not skipped |

No risk above is closed by claiming it is. Each names the evidence that is missing.
