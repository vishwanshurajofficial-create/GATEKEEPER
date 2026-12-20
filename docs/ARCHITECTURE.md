# GATEKEEPER architecture

GATEKEEPER answers one question about a failed pull request: **did this PR introduce the failure, or was it
already present in the base revision?** It answers by running the same command against both revisions under
equivalent conditions and sealing the result in a Replay Capsule anyone can re-verify.

## Components

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  ENTRY POINTS                                                               │
│  scripts/gatekeeper.ts      scripts/github.ts      quickstart.ts            │
│  (npm run investigate)      (npm run github)       (Omega SDK agent)        │
└───────────────┬─────────────────────┬───────────────────────┬───────────────┘
                │                     │                       │
                ▼                     ▼                       ▼
┌───────────────────────────┐ ┌──────────────────────┐ ┌─────────────────────┐
│ src/execution/scenarios.ts│ │ src/github/          │ │ omega.agent.json    │
│ 9 simulated fixtures      │ │  acquisition →       │ │ model: gateway      │
│ (deterministic, no I/O)   │ │  incident →          │ │ gatewayModel() reads│
└───────────────┬───────────┘ │  operations          │ │ OMEGA_MODEL_* env   │
                │             └──────────┬───────────┘ └─────────────────────┘
                │                        │
                ▼                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│  src/orchestrator.ts — validates, checks environment equivalence,           │
│  executes both revisions, collects evidence, hands off to diagnosis         │
└───────────────┬─────────────────────────────────────────┬───────────────────┘
                │                                         │
                ▼                                         ▼
┌───────────────────────────────────┐   ┌─────────────────────────────────────┐
│ src/execution/adapter.ts (seam)   │   │ src/diagnosis.ts — R1..R9 rules     │
│  ├─ simulated.ts   labelled       │   │ pure, no clock/randomness/I-O       │
│  │                 `simulated`    │   │ → pr_regression | no_regression |   │
│  └─ docker/adapter.ts labelled    │   │   inconclusive                      │
│                    `real`         │   └─────────────────┬───────────────────┘
│     ├ args.ts   argv validation   │                     │
│     ├ process.ts                  │                     ▼
│     ├ snapshot.ts image digest    │   ┌─────────────────────────────────────┐
│     └ reporter.ts JSON parsing    │   │ src/capsule.ts — canonical JSON +   │
└───────────────────────────────────┘   │ SHA-256, seal, independent verify   │
                                        └─────────────────┬───────────────────┘
                                                          │
                                                          ▼
                                        ┌─────────────────────────────────────┐
                                        │ capsules/*.json — immutable evidence│
                                        │ sealed, digest-checked, replayable  │
                                        └─────────────────────────────────────┘
```

## The trust spine

Four properties hold everything else together. Each is enforced in code, not by convention.

| Property | Where it is enforced | Why it matters |
| --- | --- | --- |
| **Untrusted code never runs on the host** | `src/execution/docker/adapter.ts` | Replayed repositories execute only inside a hardened container with no network, no credentials, no socket and no host mount. |
| **The image is a digest, never a tag** | `snapshot.ts` | `gatekeeper-vitest-runner:2.0.0` resolves to an immutable `sha256:` id, which the capsule records. A tag that does not resolve fails the run instead of planning one without an identity. |
| **The connector cannot write** | `src/github/operations.ts` | Every operation is a `GET`. A test asserts no request in incident construction uses another method. |
| **Evidence is sealed and re-checkable** | `src/capsule.ts` | Canonical JSON + SHA-256. `npm run investigate -- verify <capsule>` recomputes the digest and replays the diagnosis from stored evidence, independently of the code path that produced it. |

## Why the diagnosis can be trusted

`src/diagnosis.ts` is pure: no clock, no randomness, no I/O. Given the same evidence it produces the same
classification. Incomplete or errored repetitions are counted as **missing evidence, never as passes** —
which is why several capsules classify as `inconclusive` rather than guessing. A causal claim requires a
complete evidence set.

The capsule records what actually happened, including that this is a local Docker replay and not GitHub's
runner. GATEKEEPER never claims to reproduce GitHub's environment.

## Data flow in one sentence

A failed run becomes an `Incident` (`src/github/incident.ts`), which becomes an `InvestigationRequest`, which
the orchestrator executes against both revisions through the `ExecutionAdapter` seam, whose evidence the
diagnosis rules classify, whose verdict the capsule seals.
