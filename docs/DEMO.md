# GATEKEEPER — three-minute demonstration

Nothing here is simulated unless it says so. Every command was exercised before this script was written.

## 0:00 — The question (20s)

> "A pull request fails CI. Did this PR cause the failure, or was it already broken?"

That single question decides whether an author reverts, or whether they were never the cause. Most CI UIs
answer it with a red X.

## 0:20 — The evidence already on disk (30s)

```bash
ls capsules/ | wc -l
```

Eight sealed Replay Capsules, every one executed in Docker. Verify any of them, independently of the code
that produced it:

```bash
npm run investigate -- verify capsules/capsule-a3e7589f609e6a6aeca06370928872aa.json
```

Expected output: `Valid: yes` · `Digest matches: yes` · `Diagnosis reproducible: yes`.

Be precise about what the eight are, because a demo that blurs this is worthless: **one** is a real GitHub
incident (`github.com/vishwanshurajofficial-create/gatekeeper-vitest-demo`, PR #1); the other **seven** are
replays of the `gatekeeper-fixture/vitest-basic` fixture repository. All eight are `executionMode: real` —
they ran containers, not scripted adapters. Three classify `pr_regression`; five classify `inconclusive`
because their evidence set is incomplete, which is the honest outcome rather than a guess.

## 0:50 — Live: a real failed PR (60s)

The real incident this proves against is PR #1 of `gatekeeper-vitest-demo`:

| Field | Value |
| --- | --- |
| Repository | `github.com/vishwanshurajofficial-create/gatekeeper-vitest-demo` |
| Base | `refs/heads/main` @ `30f79e622a26b93f68d5baec93dffbebb2cdd389` |
| PR head | `refs/pull/1/head` @ `7a42f64efd6393554a94fa3f359be05b5be9e991` |
| Investigation | `a3e7589f609e6a6aeca06370928872aa` |

```bash
# list failed pull-request runs on the demo repository
npm run github -- list --repo vishwanshurajofficial-create/gatekeeper-vitest-demo

# inspect one run: jobs, PR, both SHAs, log outcomes
npm run github -- inspect --repo vishwanshurajofficial-create/gatekeeper-vitest-demo --run <id-from-list>
```

Then the whole pipeline, using the id the list printed:

```bash
npm run github -- investigate --repo vishwanshurajofficial-create/gatekeeper-vitest-demo --run <id-from-list> --live-credentials --out capsules
```

The run id is not stored inside the capsule; the capsule pins the two commit SHAs instead, which is what makes
the evidence replayable after the run is gone.

This acquires both exact revisions, resolves the runner image to a `sha256:` digest, replays the same command
against **base** and **PR** in hardened containers, and seals the verdict.

Say out loud: *"Untrusted repository code never touches this host. No network, no credentials, no Docker
socket, no host mount."*

## 1:50 — Why the verdict is trustworthy (40s)

```bash
npm run investigate -- verify capsules/<the-new-capsule>.json
```

Three guarantees, each enforced in code:

1. The image is a **digest**, never a tag — a tag that does not resolve fails the run instead of planning one.
2. Incomplete repetitions are counted as **missing evidence, never as passes** — which is why several capsules
   honestly report `inconclusive` rather than guessing.
3. The diagnosis engine is pure: no clock, no randomness, no I/O. Same evidence, same verdict, always.

## 2:30 — The repair loop (30s)

A `pr_regression` capsule hands off to a repair on a **separate** branch, which is verified by a real GitHub
Actions run rather than a local test. The repaired candidate was pushed to
`demo/intentional-discount-regression` and confirmed green in CI: **4/4 tests passed**.

And the quality gate: SonarQube Cloud runs in CI over Secretless OIDC and reports passing on `main`.

## 3:00 — Close (10s)

> "GATEKEEPER does not guess. It runs both revisions under equivalent conditions and seals the evidence so
> anyone can check the answer. Every claim in this demo is backed by a capsule you can verify yourself."

---

## If the judges ask about Omega (outside the three minutes)

Have this ready to run; it takes about ten seconds and spends nothing:

```bash
npx tsx scripts/omega-offline-orchestration.ts
```

It drives the real `DurableRunController` and `OmegaRuntime` with the six registered GATEKEEPER tools, using
a provider labelled `DeterministicOfflineProvider (deterministic offline test provider, not a live model)`.
The runtime offers the tools, the provider picks `list_capsules`, the real handler returns **8** capsules,
then `read_incident_evidence` returns **4 recorded runs** for the first one — and the run ends `succeeded`
with 5 checkpoints.

Say exactly this: *"This proves the runtime dispatches our tools and that real results reach the model. It
does not prove a live model would choose them."* Do not upgrade that claim under questioning.

If a judge asks why there is no live run: Freepi's own documentation says the free unlimited DeepSeek lane
covers signed-in CLI and Desktop users only, and that the Inference API — the only route this project has —
is not on that lane. The remaining daily allowance cannot be read from here, so no live call was made.

## If something fails on the day

- **No Docker daemon** → skip to the capsule verification at 0:20. That alone proves the engine.
- **No network / GitHub unavailable** → use `npm run investigate` (the simulated adapter). It is labelled
  `simulated` in the capsule; say so.
- **Never** claim a live result from a simulated run. The capsules record `executionMode` precisely so this
  distinction cannot be blurred.

## What this demo does *not* claim

- No six-hour unattended run.
- No forced worker-death or pull-the-plug recovery. Graceful `omega runs pause` / `resume` **is** proven and
  can be shown, but it is a different property and is not presented as recovery.
- No live model choosing a GATEKEEPER tool. The six tools and the SDK durable worker are proven by
  `npx tsx scripts/omega-offline-orchestration.ts`, which uses a labelled deterministic offline test
  provider. That is runtime dispatch, not live inference.
- Exactly-once execution, or mid-agent-step checkpoint continuation.
