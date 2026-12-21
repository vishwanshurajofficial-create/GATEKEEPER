import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AcceptanceFailure,
  acceptanceChecks,
  assertDefaultDenyContext,
  assertImmutableImageId,
  assertPinnedDockerfile,
  main
} from "../../scripts/docker-acceptance.js";
import type { ProcessOutcome } from "../../src/execution/docker/process.js";
import type { InvestigationEvidence, InvestigationDiagnosis, TestRun } from "../../src/domain.js";
import { diagnose } from "../../src/diagnosis.js";

/**
 * Orchestration contracts for the acceptance operation.
 *
 * Nothing here runs Docker. Every fake below replaces the docker runner, so a passing test proves
 * the control flow — the order, the arguments, the abort paths and the verdict — and never that a
 * container executed. The one real capability exercised is capsule construction, which uses the
 * production engine.
 */

const DIGEST = `sha256:${"a".repeat(64)}`;
const BASE_DIGEST = `sha256:${"b".repeat(64)}`;

// The digest the reviewed Dockerfile actually pins; validation rejects any other.
const PINNED_DOCKERFILE = [
  "FROM node:22.15.0-bookworm-slim@sha256:557e52a0fcb928ee113df7e1fb5d4f60c1341dbda53f55e3d815ca10807efdce",
  "USER 1000:1000",
  ""
].join("\n");
const DEFAULT_DENY = "**\n!package.json\n!run.mjs\n";

interface Call {
  readonly argv: readonly string[];
  readonly timeoutMs: number;
}

function ok(stdout = ""): ProcessOutcome {
  return { exitCode: 0, stdout, stderr: "", timedOut: false } as ProcessOutcome;
}

function bad(stderr: string, exitCode = 1): ProcessOutcome {
  return { exitCode, stdout: "", stderr, timedOut: false } as ProcessOutcome;
}

/**
 * A docker runner that answers by subcommand. `overrides` lets a test make one step fail; every
 * call is recorded so the sequence can be asserted.
 */
function fakeDocker(overrides: Partial<Record<string, ProcessOutcome>> = {}): {
  runner: (argv: readonly string[], timeoutMs: number) => Promise<ProcessOutcome>;
  calls: Call[];
} {
  const calls: Call[] = [];
  const runner = async (argv: readonly string[], timeoutMs: number): Promise<ProcessOutcome> => {
    calls.push({ argv, timeoutMs });
    const verb = argv[0] === "image" ? `image ${argv[1]}` : (argv[0] ?? "");
    // The two image inspections target different images: the pinned base, then the built one.
    const builtInspect = verb === "image inspect" && argv[2] !== BASE_DIGEST;
    const override = (builtInspect ? overrides["image inspect built"] : undefined) ?? overrides[verb];
    if (override) {
      return override;
    }
    switch (verb) {
      case "version":
        return ok("27.0.0\n");
      case `image inspect`:
        return argv[2] === BASE_DIGEST ? ok(`${BASE_DIGEST}\n`) : ok(`${DIGEST}\n`);
      case "image inspect built":
        return ok("gatekeeper-vitest-runner:2.0.0\n");
      case "build":
        return ok("");
      case "run":
        return ok("ok\n");
      default:
        return ok("");
    }
  };
  return { runner, calls };
}

function run(role: "base" | "pr", repetition: number, exitCode: number): TestRun {
  return {
    runId: `${role}-${repetition}`,
    role,
    commitSha: role === "base" ? "1".repeat(40) : "2".repeat(40),
    repetition,
    profileId: "vitest-basic",
    argv: ["npx", "vitest", "run"],
    environment: {
      os: "linux",
      arch: "arm64",
      runtime: "node22.15.0",
      ciProvider: "none",
      container: { reference: "img:1", digest: DIGEST }
    },
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    durationMs: 1000,
    exitCode,
    outcome: exitCode === 0 ? "passed" : "failed",
    // A failing run must carry the failure it hit, or the diagnosis is rightly inconclusive.
    failureSignatures:
      exitCode === 0
        ? []
        : [
            {
              // A stable regression reports the same signature every repetition; a per-repetition
              // id would (correctly) be diagnosed as intermittent.
              id: "sig-discount",
              testId: "discount.spec.ts > applies the tier discount",
              errorType: "AssertionError",
              message: "expected 90 to be 95"
            }
          ],
    artifacts: [],
    executionMode: "real"
  } as unknown as TestRun;
}

function evidence(runs: readonly TestRun[]): InvestigationEvidence {
  const env = {
    os: "linux",
    arch: "arm64",
    runtime: "node22.15.0",
    ciProvider: "none",
    container: { reference: "img:1", digest: DIGEST }
  };
  return {
    investigationId: "inv-1",
    request: {
      repository: "gatekeeper-fixture/vitest-basic",
      title: "Fixture discount defect",
      baseCommit: { repository: "gatekeeper-fixture/vitest-basic", sha: "1".repeat(40), ref: "refs/heads/main" },
      prCommit: { repository: "gatekeeper-fixture/vitest-basic", sha: "2".repeat(40), ref: "refs/heads/main" },
      profile: {
        profileId: "vitest-basic",
        language: "typescript",
        testRunner: "vitest",
        argv: ["npx", "vitest", "run"],
        repetitions: 2,
        timeoutSeconds: 120,
        container: { reference: "img:1", digest: DIGEST }
      }
    },
    executionMode: "real",
    adapterId: "docker:img:1",
    runs,
    environment: {
      base: env,
      pr: env,
      comparison: { equivalent: true, differences: [] }
    },
    executionSkipped: false,
    skipReason: null,
    clockKind: "system",
    clockOrigin: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z"
  } as unknown as InvestigationEvidence;
}

function diagnosis(classification: string): InvestigationDiagnosis {
  const summary = { role: "base", total: 1, passed: 1, failed: 0, incomplete: 0, errors: 0, complete: true, failureSignatureIds: [], distinctFailureSets: [] };
  return {
    classification,
    summary: "fixture",
    base: summary,
    pr: { ...summary, role: "pr" },
    rules: [],
    uncertainties: []
  } as unknown as InvestigationDiagnosis;
}

const tmpDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-accept-run-"));
  tmpDirs.push(dir);
  return dir;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("assertPinnedDockerfile", () => {
  it("returns the FROM line of a reviewed Dockerfile", () => {
    expect(assertPinnedDockerfile(PINNED_DOCKERFILE)).toContain("@sha256:");
  });

  it("rejects a floating tag", () => {
    expect(() => assertPinnedDockerfile("FROM node:22\nUSER 1000:1000\n")).toThrow(AcceptanceFailure);
  });

  it("rejects a different digest than the audited base", () => {
    expect(() => assertPinnedDockerfile(`FROM node@sha256:${"d".repeat(64)}\nUSER 1000:1000\n`)).toThrow(
      /unexpected base digest/
    );
  });

  it("rejects an image that would run as root", () => {
    expect(() => assertPinnedDockerfile(PINNED_DOCKERFILE.replace("USER 1000:1000", "USER root"))).toThrow(
      /non-root user/
    );
  });
});

describe("assertDefaultDenyContext", () => {
  it("returns only the explicitly allowed entries", () => {
    expect(assertDefaultDenyContext(DEFAULT_DENY)).toEqual(["!package.json", "!run.mjs"]);
  });

  it("ignores blank lines and comments", () => {
    expect(assertDefaultDenyContext("# why\n\n**\n\n!a\n")).toEqual(["!a"]);
  });

  it("rejects a context that is not default-deny", () => {
    expect(() => assertDefaultDenyContext("!package.json\n**\n")).toThrow(/not default-deny/);
  });
});

describe("assertImmutableImageId", () => {
  it("accepts a sha256 id", () => {
    expect(assertImmutableImageId(` ${DIGEST} \n`)).toBe(DIGEST);
  });

  it("rejects a tag or an empty answer", () => {
    expect(() => assertImmutableImageId("gatekeeper-vitest-runner:2.0.0")).toThrow(/not an immutable sha256 digest/);
    expect(() => assertImmutableImageId("")).toThrow(/not an immutable sha256 digest/);
  });
});

describe("acceptanceChecks", () => {
  const passing = () => [run("base", 1, 0), run("base", 2, 0), run("pr", 1, 1), run("pr", 2, 1)];

  function outcomes(checks: ReadonlyArray<readonly [string, boolean]>): Record<string, boolean> {
    return Object.fromEntries(checks.map(([label, ok]) => [label, ok]));
  }

  it("accepts a clean regression with real Docker evidence", () => {
    const checks = acceptanceChecks({
      evidence: evidence(passing()),
      diagnosis: diagnosis("pr_regression"),
      digest: DIGEST,
      capsuleVerified: true
    });
    expect(checks.every(([, ok]) => ok)).toBe(true);
  });

  it("rejects when a base repetition failed", () => {
    const runs = [run("base", 1, 0), run("base", 2, 1), run("pr", 1, 1), run("pr", 2, 1)];
    const checks = outcomes(
      acceptanceChecks({ evidence: evidence(runs), diagnosis: diagnosis("pr_regression"), digest: DIGEST, capsuleVerified: true })
    );
    expect(checks["base revision passes (both repetitions)"]).toBe(false);
  });

  it("rejects a single repetition, since one run cannot show a regression", () => {
    const runs = [run("base", 1, 0), run("pr", 1, 1)];
    const checks = outcomes(
      acceptanceChecks({ evidence: evidence(runs), diagnosis: diagnosis("pr_regression"), digest: DIGEST, capsuleVerified: true })
    );
    expect(checks["base revision passes (both repetitions)"]).toBe(false);
    expect(checks["pr revision fails (both repetitions)"]).toBe(false);
  });

  it("rejects a pr revision that passed", () => {
    const runs = [run("base", 1, 0), run("base", 2, 0), run("pr", 1, 0), run("pr", 2, 0)];
    const checks = outcomes(
      acceptanceChecks({ evidence: evidence(runs), diagnosis: diagnosis("pr_regression"), digest: DIGEST, capsuleVerified: true })
    );
    expect(checks["pr revision fails (both repetitions)"]).toBe(false);
  });

  it("rejects runs that disagree on the image digest", () => {
    const runs = passing();
    const drifted = { ...runs[3]!, environment: { ...runs[3]!.environment, container: { reference: "img:1", digest: BASE_DIGEST } } };
    const checks = outcomes(
      acceptanceChecks({ evidence: evidence([...runs.slice(0, 3), drifted]), diagnosis: diagnosis("pr_regression"), digest: DIGEST, capsuleVerified: true })
    );
    expect(checks["all runs use one immutable digest"]).toBe(false);
  });

  it("rejects a simulated run dressed as acceptance evidence", () => {
    const runs = passing();
    const simulated = { ...runs[0]!, executionMode: "simulated" as const };
    const checks = outcomes(
      acceptanceChecks({ evidence: evidence([simulated, ...runs.slice(1)]), diagnosis: diagnosis("pr_regression"), digest: DIGEST, capsuleVerified: true })
    );
    expect(checks["execution is real and Docker-backed"]).toBe(false);
  });

  it("rejects a classified diagnosis other than pr_regression, and a failed capsule", () => {
    const checks = outcomes(
      acceptanceChecks({ evidence: evidence(passing()), diagnosis: diagnosis("flaky"), digest: DIGEST, capsuleVerified: false })
    );
    expect(checks["diagnosis is pr_regression"]).toBe(false);
    expect(checks["capsule integrity verifies"]).toBe(false);
  });
});

describe("main orchestration", () => {
  interface Deps {
    readonly docker: ReturnType<typeof fakeDocker>;
    readonly outDir: string;
    readonly deps: Parameters<typeof main>[0];
  }

  /**
   * A dependency set where only the docker runner is real-ish. The fixture repo is a throwaway
   * directory, and the adapter/investigation seams are stubs that record what they were handed.
   */
  function scenario(
    overrides: Partial<Record<string, ProcessOutcome>> = {},
    opts: { runs?: readonly TestRun[]; adapterThrows?: boolean } = {}
  ): Deps {
    const outDir = tempDir();
    const fake = fakeDocker(overrides);
    const runs = opts.runs ?? [run("base", 1, 0), run("base", 2, 0), run("pr", 1, 1), run("pr", 2, 1)];
    const created = {
      adapter: { adapterId: "docker:img:1" },
      digest: DIGEST,
      snapshots: { base: { fileCount: 3 }, pr: { fileCount: 4 } },
      scratchRoot: tempDir()
    };
    return {
      docker: fake,
      outDir,
      deps: {
        docker: fake.runner,
        createFixture: () => ({ path: tempDir(), baseSha: "1".repeat(40), prSha: "2".repeat(40) }),
        removeFixture: () => undefined,
        createAdapter: async () => {
          if (opts.adapterThrows) {
            throw new Error("git archive failed");
          }
          return created as never;
        },
        cleanup: () => undefined,
        // The real diagnosis engine, so step 11's reproducibility check is genuinely exercised.
        runInvestigation: async () => ({ evidence: evidence(runs), diagnosis: diagnose(evidence(runs)) }),
        clock: {
          kind: "system",
          origin: "2026-01-01T00:00:00.000Z",
          at: () => "2026-01-01T00:00:00.000Z"
        },
        dockerfile: PINNED_DOCKERFILE,
        dockerignore: DEFAULT_DENY,
        argv: ["capsules", outDir]
      } as unknown as Parameters<typeof main>[0]
    };
  }

  it("runs the daemon, image and probe steps in order and writes a verified capsule", async () => {
    const s = scenario();
    const code = await main(s.deps);

    const verbs = s.docker.calls.map((call) => `${call.argv[0]} ${call.argv[1] ?? ""}`.trim());
    expect(verbs).toEqual(["version --format", "image inspect", "build --platform", "image inspect", "run --rm"]);
    // The probe inspects the digest that step 5 resolved, not the tag.
    expect(s.docker.calls[4]!.argv).toContain(DIGEST);
    expect(s.docker.calls[4]!.argv).toContain("--network");
    expect(s.docker.calls[4]!.argv).toContain("none");

    const logged = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(code, logged).toBe(0);
    const written = readdirSync(s.outDir).filter((name) => name.endsWith(".json"));
    expect(written).toHaveLength(1);
  });

  it("reports NOT ACCEPTED when both revisions pass, so there is no regression to accept", async () => {
    const s = scenario({}, { runs: [run("base", 1, 0), run("base", 2, 0), run("pr", 1, 0), run("pr", 2, 0)] });
    expect(await main(s.deps)).toBe(1);
    const logged = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(logged).toContain("RESULT: NOT ACCEPTED");
    expect(logged).toContain("FAIL  pr revision fails (both repetitions)");
  });

  it("verifies the sealed capsule against the production diagnosis engine", async () => {
    const s = scenario();
    expect(await main(s.deps)).toBe(0);
    const logged = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(logged).toContain("PASS  capsule integrity verifies");
    expect(logged).toContain("PASS  diagnosis is pr_regression");
    expect(logged).toContain("RESULT: ACCEPTED");
  });

  it("fails fast when the daemon is unavailable, without building", async () => {
    const s = scenario({ version: bad("Cannot connect to the Docker daemon") });
    expect(await main(s.deps)).toBe(1);
    expect(s.docker.calls).toHaveLength(1);
  });

  it("fails when the pinned base image is missing locally", async () => {
    const s = scenario({ "image inspect": bad("no such image", 1) });
    expect(await main(s.deps)).toBe(1);
    // It never reached the build.
    expect(s.docker.calls.map((c) => c.argv[0])).not.toContain("build");
  });

  it("rejects a built image whose id is a tag rather than an immutable digest", async () => {
    const s = scenario({ "image inspect built": ok("gatekeeper-vitest-runner:2.0.0\n") });
    expect(await main(s.deps)).toBe(1);
    // Rejected at step 5, before the probe or any container execution.
    expect(s.docker.calls.map((c) => c.argv[0])).not.toContain("run");
  });

  it("fails when the in-image vitest probe answers anything but ok", async () => {
    const s = scenario({ run: ok("missing\n") });
    expect(await main(s.deps)).toBe(1);
  });

  it("fails when the build exits nonzero", async () => {
    const s = scenario({ build: bad("build failed", 1) });
    expect(await main(s.deps)).toBe(1);
  });

  it("fails when vitest is absent from the image", async () => {
    const s = scenario({ run: bad("missing vitest", 1) });
    expect(await main(s.deps)).toBe(1);
  });

  it("propagates a fixture/adapter failure instead of reporting acceptance", async () => {
    const s = scenario({}, { adapterThrows: true });
    await expect(main(s.deps)).rejects.toThrow(/git archive failed/);
  });

  it("returns 2 for a bad command rather than running a build", async () => {
    const s = scenario();
    const code = await main({ ...s.deps, argv: ["capsules", "a", "b"] } as Parameters<typeof main>[0]);
    expect(code).toBe(2);
    expect(s.docker.calls).toHaveLength(0);
  });

  it("cleans up the scratch root even when the operation is not accepted", async () => {
    const s = scenario({}, { runs: [run("base", 1, 0), run("base", 2, 0), run("pr", 1, 0), run("pr", 2, 0)] });
    const cleaned: string[] = [];
    const removed: string[] = [];
    const code = await main({
      ...s.deps,
      cleanup: (root: string) => cleaned.push(root),
      removeFixture: (path: string) => removed.push(path)
    } as Parameters<typeof main>[0]);
    expect(code).toBe(1);
    expect(cleaned).toHaveLength(1);
    expect(removed).toHaveLength(1);
  });
});
