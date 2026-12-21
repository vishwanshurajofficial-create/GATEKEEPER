# GATEKEEPER — evidence index

Every identifier below was read from the repository or from GitHub at the time this file was written.
Nothing here is reconstructed from memory. Where a claim is absent, the gap is recorded rather than filled.

## Release identifiers

| Fact | Value |
| --- | --- |
| Published `main` | `97b0d8e77f70e6e365cd97fd7adb25a59ffd855e` |
| Quality-restoration merge commit | `8d6b6c25e7a02ad021ae97341020ae418955092f` |
| Gate-passing PR head | `0dc455f07f9bb3cd605b4ab10aac2c1b76f540b4` |
| `main` before the PR | `d133e00e6cf6d0dd968acdde5d7e029ec8b27bda` |
| Repository | `github.com/vishwanshurajofficial-create/GATEKEEPER`, public, Apache-2.0 |

## GitHub Actions runs

| Run ID | Branch | Result | What it evidences |
| --- | --- | --- | --- |
| `50794079970` | `main` | success | Documentation reconciliation on the published release |
| `50789483556` | `main` | success | The merge of PR #1; the release-verified workflow |
| `50782017419` | `fix/sonar-quality-restoration` | success | The actual SonarQube quality-gate PASS on `0dc455f` |
| `50765770795` | `fix/sonar-quality-restoration` | failure | The gate failing before the fix — kept as the honest before-state |
| `50522382702` | `main` | success | Earlier `main` build |
| `50613349590`, `50521241491` | `main` | failure | Historical failures, not presented as passes |

The two failing runs are listed deliberately. A submission that hides its red runs cannot be checked.

## Replay Capsules

Eight capsules, every one `executionMode: real` — each executed in Docker, none from a scripted adapter.
The digest column is the capsule's own `integrity.digest`, re-derivable with
`npm run investigate -- verify capsules/<file>`.

| Capsule | Classification | `integrity.digest` |
| --- | --- | --- |
| `a3e7589f609e6a6aeca06370928872aa` | `pr_regression` | `1fc03ac5176a702a3cdec8af3d989421a5d24ec4edec4003dd441de4d0dfe59e` |
| `aecc038cdc5a7ecc66ba402fec2a43d7` | `pr_regression` | `9d86b3db2a171396d324a77dc4cba4be53c40135f9f81adb9a1957f7853a61e5` |
| `c74289f6a04bd6fab50515cc57e27ec7` | `pr_regression` | `250dc3f656c23f197ce55013b7edcbd3167b62688b281a230e5537fd15d89778` |
| `1898b2248530e68ab82fcb7bdaa5736e` | `inconclusive` | `1ecaef222d08ba93ffba715588eec6bc878ebc0ba41fa1d2f854a5cd4c6eb2c6` |
| `8df6006d91739f96cc42fca474394156` | `inconclusive` | `b60afc5f1f12a683f7695afb1f783c9b2ed45a24dfe62b23d5a44683bb46b037` |
| `9d50525690ad788f7ac94ee3a5ed4bcf` | `inconclusive` | `33c627509d1771f96e667569057cff7366c3dc2e5ba1f9716bc7055d03bdc0ac` |
| `b328e6e17ff7a29516f9bb823329ff4c` | `inconclusive` | `c35db65d99165abb84e64cdb3c65bf973de1f58e3b3a66df1d24002ec11bf25c` |
| `c33c2d0145adf8249345acfb3044f699` | `inconclusive` | `afa3a215e828e5aea4134831fcac2b9b74876907695150d06c4d8cfa6eab5835` |

**Three `pr_regression`, five `inconclusive`.** The five are not failures — they record that a repetition
did not complete (`exit=127`, `exit=126`, `exit=1`), so the evidence set cannot support a causal claim. That
outcome is the design working: an incomplete repetition is counted as missing evidence, never as a pass.

**One** capsule is a live GitHub incident (`gatekeeper-vitest-demo`, PR #1). The other **seven** are replays
of the `gatekeeper-fixture/vitest-basic` fixture repository. "Eight capsules" must never be said as "eight
live incidents."

## Durable runs

| Run ID | Terminal state | What it proves |
| --- | --- | --- |
| `durable_run_9142aa7a-e6a7-4e03-809e-97a2a71fe8cc` | `succeeded`, 5 checkpoints | The runtime dispatches the six GATEKEEPER tools; 2 dispatches returned 8 capsules and 4 recorded runs |
| `durable_run_85208c54` | `succeeded` | Durable queue → worker → terminal state |
| `durable_run_eea29802-0b32-448f-ab37-5743f27c42a4` | `succeeded` | The gateway credential path works. **This run declared no tools and made zero tool calls** |

The first two used `DeterministicOfflineProvider`, labelled as such in its own output. They are runtime
dispatch evidence, not live inference. The third reached a live gateway but proves nothing about tool
selection.

## Verification commands

| Command | Last observed result |
| --- | --- |
| `npx tsc --noEmit` | exit `0` |
| `npx vitest run` | `344 passed / 0 failed`, 30 files |
| `npx omega validate --spec omega.agent.json --json` | exit `0`, `unresolvedTools: []` |
| `npx omega workflow validate omega.workflow.json --json` | exit `0`, `ok: true` |
| `npx omega framework check … --json` | exit `0`, `passed: true`, 0 errors |
| `npx tsx scripts/check-scaffold.ts` | `No blocking scaffold tool markers found.` |
| `npm run investigate -- verify capsules/<file>` | every capsule: valid, digest matches, diagnosis reproducible |

## Recording sequence (maps to `docs/DEMO.md`)

Run this as one continuous take. Each row is a screen state, not a new setup.

| Clock | On screen | Command to type |
| --- | --- | --- |
| 0:00 | Terminal, repository root, nothing pre-run | — |
| 0:20 | The eight capsule filenames | `ls capsules/ \| wc -l` |
| 0:25 | Verification output, three `yes` lines | `npm run investigate -- verify capsules/capsule-a3e7589f609e6a6aeca06370928872aa.json` |
| 0:50 | Failed PRs on the demo repository | `npm run github -- list --repo vishwanshurajofficial-create/gatekeeper-vitest-demo` |
| 1:10 | Docker build + both revisions replaying | `npm run github -- investigate --repo … --run <id> --live-credentials --out capsules` |
| 1:50 | `Valid: yes` / `Digest matches: yes` on the new capsule | `npm run investigate -- verify capsules/<new>.json` |
| 2:30 | The green CI run for the repair branch | Browser: the `demo/intentional-discount-regression` run |
| 2:50 | Quality gate, all six conditions | Browser: CI run `50782017419` |
| 3:00 | Close | — |

If the Docker daemon is absent on the day, start the recording at 0:20 with capsule verification — it
proves the engine on its own. If the network is down, say `simulated` out loud when you use the simulated
adapter. Never let a simulated run pass as a live one.

## The four gaps

| # | Gap | Why it is still open |
| --- | --- | --- |
| 12 | Live DeepSeek choosing a GATEKEEPER tool | No zero-cost live route is verified (below). No run has been attempted with a live model and tools |
| 13 | Six-hour unattended run | Depends on #12 and on a confirmed zero-cost boundary. Launcher exists locally at `.local/six-hour/launch.sh` — gitignored, so it is absent from the repository — and was never started |
| 14 | Pull-the-plug / worker-death recovery | Never observed. Graceful `omega runs pause` / `resume` **is** proven and is reported separately |
| 15 | Feedback form | The form URL appears nowhere in this repository. Only the organiser can supply it |

`omega worker --recover-stale-after-ms` and `omega runs pause`/`resume` are both present in the installed
1.0.1 binary. Their existence is not evidence that recovery works — no run has been observed recovering.

## Why there is no live inference

Freepi's own documentation states that the free unlimited DeepSeek lane applies to **signed-in CLI and
Desktop users only**, and explicitly lists the Inference API as outside that lane:

> "Guests, Freepi Web (Handoff), Bots, and the Inference API are not on this uncounted lane."
> — <https://freepi.ai/docs/models-and-limits>

Omega's provider catalog contains no FreePi vendor entry. The project routes to FreePi through the
`OMEGA_MODEL_BASE_URL` gateway, which is the Inference API — the lane the documentation excludes. Requests
there draw on a server-set free daily allowance whose current balance cannot be read, because a signed-in
FreePi client is not installed on this machine (`~/.freepi/` holds only `skills`).

Omega 1.0.1 **does** list two genuinely keyless, local vendors — `ollama` and `lmstudio` — which are zero
cost by construction. Neither is installed here.
