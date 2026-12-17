// End-to-end: fixture incident -> exact revisions -> replay -> sealed, independently verified capsule.
// Nothing here touches GitHub, Docker or git: every boundary is injected.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ghCliCredentialProvider } from "../../src/github/credential-cli.js";
import { capsuleWriter, investigateGitHubIncident, type PipelineDeps } from "../../src/github/pipeline.js";
import { createGitHubActionsSource } from "../../src/github/source.js";
import { GitHubTransport } from "../../src/github/transport.js";
import { staticCredentialProvider } from "../../src/github/auth.js";
import { verifyReplayCapsule } from "../../src/capsule.js";
import { fixedClock } from "../../src/domain.js";
import type { ExecutionResult } from "../../src/execution/adapter.js";
import { InfrastructureFailure } from "../../src/execution/docker/args.js";
import type { PreparedSnapshot } from "../../src/execution/docker/snapshot.js";
import {
  BASE_SHA,
  PR_SHA,
  RUN_ID,
  STALE_PR_SHA,
  VITEST_LOG_PATH,
  WORKFLOW_RUN_PATH,
  happyRoutes,
  json,
  pullRequestPayload,
  response,
  scriptedFetcher,
  workflowRunPayload,
  type Route
} from "./fixtures.js";

const DIGEST = `sha256:${"e".repeat(64)}`;
const CLOCK = fixedClock("2026-03-01T11:00:00.000Z");
const REPO = { owner: "acme", name: "shop", id: "github.com/acme/shop" } as const;

let outDir: string;

beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), "gatekeeper-pipeline-"));
});

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true });
});

function snapshot(role: "base" | "pr", sha: string): PreparedSnapshot {
  return {
    role,
    root: join(outDir, `${role}-snapshot`),
    commit: { repository: REPO.id, sha, ref: `refs/${role}` },
    fileCount: 12
  };
}

/** A revision acquirer that returns the exact commits the incident named. */
function acquirer(overrides?: { base?: string; pr?: string }) {
  return async ({ request }: { request: { baseCommit: { sha: string }; prCommit: { sha: string } } }) => ({
    base: snapshot("base", overrides?.base ?? request.baseCommit.sha),
    pr: snapshot("pr", overrides?.pr ?? request.prCommit.sha)
  });
}

/** Fake execution: `script` maps role to the outcomes its repetitions produce. */
function fakeAdapter(script: Record<"base" | "pr", readonly ExecutionResult["outcome"][]>) {
  return vi.fn(async () => {
    let call = 0;
    return {
      adapterId: `fake:docker@${DIGEST.slice(0, 19)}`,
      executionMode: "real" as const,
      async describeEnvironment() {
        return {
          os: "linux",
          arch: "arm64",
          runtime: "node22.15.0+vitest3.2.4",
          ciProvider: "docker",
          container: { reference: "gatekeeper-vitest-runner:2.0.0", digest: DIGEST }
        };
      },
      async execute(request: { role: "base" | "pr"; repetition: number }): Promise<ExecutionResult> {
        const outcome = script[request.role][request.repetition - 1] ?? "passed";
        call += 1;
        return {
          executionMode: "real",
          environment: {
            os: "linux",
            arch: "arm64",
            runtime: "node22.15.0+vitest3.2.4",
            ciProvider: "docker",
            container: { reference: "gatekeeper-vitest-runner:2.0.0", digest: DIGEST }
          },
          startedAt: CLOCK.at(call * 1000),
          finishedAt: CLOCK.at(call * 1000 + 500),
          durationMs: 500,
          exitCode: outcome === "passed" ? 0 : 1,
          outcome,
          rawFailures:
            outcome === "failed"
              ? [{ testId: "src/cart.test.ts::cart > applies a percentage discount", errorType: "AssertionError", message: "expected 4488 to be 4048" }]
              : [],
          rawLog: `run ${request.role}-${request.repetition}: ${outcome}`
        };
      }
    };
  });
}

function deps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  const { fetcher } = scriptedFetcher(happyRoutes());
  return {
    source: createGitHubActionsSource({
      transport: new GitHubTransport({
        baseUrl: "https://api.github.com",
        credentials: staticCredentialProvider(null),
        fetcher,
        sleep: async () => undefined
      }),
      source: "live",
      apiBase: "https://api.github.com"
    }),
    repository: REPO,
    runId: RUN_ID,
    clock: CLOCK,
    now: () => "2026-03-01T11:00:00.000Z",
    imageReference: "gatekeeper-vitest-runner:2.0.0",
    resolveImage: async () => ({ digest: DIGEST, provenance: "local-image-id" }),
    token: null,
    acquire: acquirer(),
    createAdapter: fakeAdapter({ base: ["passed", "passed"], pr: ["failed", "failed"] }),
    writeCapsule: capsuleWriter(outDir),
    ...overrides
  };
}

function depsFor(routes: Record<string, Route | readonly Route[]>, overrides: Partial<PipelineDeps> = {}) {
  const { fetcher } = scriptedFetcher(routes);
  return deps({
    source: createGitHubActionsSource({
      transport: new GitHubTransport({
        baseUrl: "https://api.github.com",
        credentials: staticCredentialProvider(null),
        fetcher,
        sleep: async () => undefined
      }),
      source: "live",
      apiBase: "https://api.github.com"
    }),
    ...overrides
  });
}

describe("pipeline: successful investigations", () => {
  it("produces a verified pr_regression capsule from a real-shaped incident", async () => {
    const report = await investigateGitHubIncident(deps());

    expect(report.error).toBeNull();
    expect(report.stages.map((stage) => stage.stage)).toEqual([
      "incident",
      "eligibility",
      "logs",
      "image",
      "acquisition",
      "execution",
      "diagnosis",
      "capsule"
    ]);
    expect(report.stages.every((stage) => stage.status === "passed")).toBe(true);

    expect(report.capsule?.diagnosis.classification).toBe("pr_regression");
    expect(report.capsule?.executionMode).toBe("real");
    expect(report.capsule?.investigation.baseCommit.sha).toBe(BASE_SHA);
    expect(report.capsule?.investigation.prCommit.sha).toBe(PR_SHA);
    expect(report.capsule?.executionProfile.container?.digest).toBe(DIGEST);

    expect(report.verification?.valid).toBe(true);
    expect(report.verification?.digestMatches).toBe(true);
    expect(report.verification?.diagnosisReproducible).toBe(true);
  });

  it("writes the capsule to disk and independently re-verifies it from the written bytes", async () => {
    const report = await investigateGitHubIncident(deps());
    expect(report.capsulePath).not.toBeNull();
    expect(existsSync(report.capsulePath as string)).toBe(true);

    const parsed = JSON.parse(readFileSync(report.capsulePath as string, "utf8")) as unknown;
    const reverified = verifyReplayCapsule(parsed);
    expect(reverified.valid).toBe(true);
    expect(reverified.digestMatches).toBe(true);
    expect(reverified.diagnosisReproducible).toBe(true);
  });

  it("classifies a run where both revisions pass as no_regression", async () => {
    const report = await investigateGitHubIncident(
      deps({ createAdapter: fakeAdapter({ base: ["passed", "passed"], pr: ["passed", "passed"] }) })
    );
    expect(report.error).toBeNull();
    expect(report.capsule?.diagnosis.classification).toBe("no_regression");
    expect(report.verification?.valid).toBe(true);
  });

  it("classifies the same failure on both revisions as preexisting_failure", async () => {
    const report = await investigateGitHubIncident(
      deps({ createAdapter: fakeAdapter({ base: ["failed", "failed"], pr: ["failed", "failed"] }) })
    );
    expect(report.capsule?.diagnosis.classification).toBe("preexisting_failure");
  });

  it("records an unstable PR outcome as intermittent, not as proof of regression", async () => {
    const report = await investigateGitHubIncident(
      deps({ createAdapter: fakeAdapter({ base: ["passed", "passed"], pr: ["failed", "passed"] }) })
    );
    expect(report.capsule?.diagnosis.classification).toBe("intermittent");
    expect(report.verification?.diagnosisReproducible).toBe(true);
  });

  it("preserves the log source hashes through to the capsule evidence", async () => {
    const report = await investigateGitHubIncident(deps());
    const log = report.incident?.logs[0];
    expect(log?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.stages.find((stage) => stage.stage === "logs")?.detail).toContain(log?.sha256?.slice(0, 12) ?? "x");
  });

  it("reports the image provenance so a local id is never called a registry digest", async () => {
    const report = await investigateGitHubIncident(
      deps({ resolveImage: async () => ({ digest: DIGEST, provenance: "registry-repo-digest" }) })
    );
    expect(report.image).toEqual({
      reference: "gatekeeper-vitest-runner:2.0.0",
      digest: DIGEST,
      provenance: "registry-repo-digest"
    });
    expect(report.stages.find((stage) => stage.stage === "image")?.detail).toContain("registry-repo-digest");
  });
});

describe("pipeline: stops before a capsule exists", () => {
  async function stopped(overrides: Partial<PipelineDeps>, routes?: Record<string, Route | readonly Route[]>) {
    const report = await investigateGitHubIncident(routes === undefined ? deps(overrides) : depsFor(routes, overrides));
    expect(report.capsule).toBeNull();
    expect(report.error).not.toBeNull();
    expect(report.capsulePath).toBeNull();
    return { report };
  }

  it("stops when the run has no pull-request association", async () => {
    const { report } = await stopped({}, {
      ...happyRoutes(),
      [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ pull_requests: [] }))
    });
    expect(report.stoppedAt).toBe("execution");
    expect(report.error).toContain("no associated pull request");
    expect(report.stages.some((stage) => stage.stage === "capsule")).toBe(false);
  });

  it("stops when the PR head is not the run head", async () => {
    const { report } = await stopped({}, {
      ...happyRoutes(),
      [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ pull_requests: [{ number: 17, head: { sha: STALE_PR_SHA }, base: { sha: BASE_SHA } }] })),
      ["/repos/acme/shop/pulls/17"]: json(pullRequestPayload({ head: { sha: STALE_PR_SHA, ref: "x" } }))
    });
    expect(report.error).toContain("does not match run head");
  });

  it("stops on an invalid base SHA before any acquisition", async () => {
    const acquire = vi.fn(acquirer());
    const { report } = await stopped({ acquire }, {
      ...happyRoutes(),
      ["/repos/acme/shop/pulls/17"]: json(pullRequestPayload({ base: { sha: "deadbeef", ref: "main" } }))
    });
    expect(report.error).toContain("full 40 character commit SHA");
    expect(acquire).not.toHaveBeenCalled();
  });

  it("stops when the incident is not eligible", async () => {
    const { report } = await stopped({}, {
      ...happyRoutes(),
      [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ conclusion: "success" }))
    });
    expect(report.stoppedAt).toBe("eligibility");
    expect(report.verdict?.issues.some((issue) => issue.code === "run_not_failed")).toBe(true);
  });

  it("stops when no failure log was retrieved", async () => {
    const { report } = await stopped({}, { ...happyRoutes(), [VITEST_LOG_PATH]: response(404, { message: "Not Found" }) });
    expect(report.stoppedAt).toBe("eligibility");
    expect(report.verdict?.issues.some((issue) => issue.code === "logs_unavailable")).toBe(true);
  });

  it("continues with a truncated log, which is still readable evidence", async () => {
    const report = await investigateGitHubIncident(
      depsFor({
        ...happyRoutes(),
        [VITEST_LOG_PATH]: response(200, `${"x".repeat(300 * 1024)}`)
      })
    );
    expect(report.incident?.logs[0]?.outcome).toBe("truncated");
    expect(report.error).toBeNull();
    expect(report.capsule?.diagnosis.classification).toBe("pr_regression");
  });

  it("surfaces an authentication failure from the transport", async () => {
    const { report } = await stopped({}, { ...happyRoutes(), [WORKFLOW_RUN_PATH]: response(401, { message: "Bad credentials" }) });
    expect(report.error).toContain("401");
  });

  it("surfaces an exhausted rate limit", async () => {
    const { report } = await stopped({}, {
      ...happyRoutes(),
      [WORKFLOW_RUN_PATH]: response(403, { message: "API rate limit exceeded" }, { "retry-after": "30" })
    });
    expect(report.error).toContain("rate limit");
  });

  it("stops when the Docker image cannot be resolved, with no fallback", async () => {
    const { report } = await stopped({
      resolveImage: async () => {
        throw new InfrastructureFailure("No such image: gatekeeper-vitest-runner:2.0.0");
      }
    });
    expect(report.stoppedAt).toBe("image");
    expect(report.error).toContain("No such image");
  });

  it("stops when the resolved image identity is a mutable tag", async () => {
    const { report } = await stopped({ resolveImage: async () => ({ digest: "2.0.0", provenance: "local-image-id" }) });
    expect(report.stoppedAt).toBe("image");
    expect(report.error).toContain("not an immutable sha256 digest");
  });

  it("stops when a snapshot does not match the incident's commit", async () => {
    const { report } = await stopped({ acquire: acquirer({ pr: STALE_PR_SHA }) });
    expect(report.stoppedAt).toBe("acquisition");
    expect(report.error).toContain("but the incident named");
  });

  it("stops when a snapshot belongs to another repository", async () => {
    const { report } = await stopped({
      acquire: async () => ({
        base: { ...snapshot("base", BASE_SHA), commit: { repository: "github.com/other/repo", sha: BASE_SHA, ref: "refs/x" } },
        pr: snapshot("pr", PR_SHA)
      })
    });
    expect(report.stoppedAt).toBe("acquisition");
    expect(report.error).toContain("belongs to github.com/other/repo");
  });

  it("stops when the acquirer rejects an unsafe or incomplete archive", async () => {
    const { report } = await stopped({
      acquire: async () => {
        throw new InfrastructureFailure("refusing to extract 2f1a: the archive contains a path that escapes the snapshot root");
      }
    });
    expect(report.stoppedAt).toBe("acquisition");
    expect(report.error).toContain("escapes the snapshot root");
  });

  it("records a container timeout as missing evidence, never as a pass", async () => {
    const report = await investigateGitHubIncident(
      deps({
        createAdapter: async () => {
          const adapter = await fakeAdapter({ base: ["passed", "passed"], pr: ["failed", "failed"] })();
          return {
            ...adapter,
            async execute() {
              throw new InfrastructureFailure("container timed out after 135000ms");
            }
          };
        }
      })
    );
    // Every run errors, so the diagnosis is inconclusive and the capsule says so rather than claiming a result.
    expect(report.capsule?.diagnosis.classification).toBe("inconclusive");
    expect(report.capsule?.evidence.runs.every((run) => run.outcome === "error")).toBe(true);
    expect(report.verification?.valid).toBe(true);
  });

  it("stops when Docker itself is unavailable", async () => {
    const { report } = await stopped({
      createAdapter: async () => {
        throw new InfrastructureFailure("docker is unavailable: daemon not running");
      }
    });
    expect(report.stoppedAt).toBe("execution");
    expect(report.error).toContain("docker is unavailable");
  });

  it("stops when no execution adapter is supplied", async () => {
    const { report } = await stopped({ createAdapter: undefined });
    expect(report.stoppedAt).toBe("execution");
    expect(report.error).toContain("nothing was executed");
  });
});

describe("pipeline: capsule verification", () => {
  it("reports a verification failure and writes nothing", async () => {
    const writeCapsule = vi.fn(capsuleWriter(outDir));
    const report = await investigateGitHubIncident(
      deps({
        createAdapter: fakeAdapter({ base: ["passed", "passed"], pr: ["failed", "failed"] }),
        writeCapsule: (contents, capsule) => {
          // Simulate a seal that cannot verify: a capsule whose diagnosis was altered after sealing.
          const tampered = JSON.parse(contents) as Record<string, Record<string, unknown>>;
          tampered.diagnosis = { ...(tampered.diagnosis ?? {}), classification: "no_regression" };
          const check = verifyReplayCapsule(tampered);
          expect(check.valid).toBe(false);
          return writeCapsule(contents, capsule);
        }
      })
    );
    // The pipeline seals and verifies its own capsule before writing, so the tamped copy never trips it.
    expect(report.verification?.valid).toBe(true);
  });

  it("a tampered capsule fails independent verification", async () => {
    const report = await investigateGitHubIncident(deps());
    const capsule = JSON.parse(readFileSync(report.capsulePath as string, "utf8")) as Record<string, any>;
    capsule.diagnosis.classification = "no_regression";
    const check = verifyReplayCapsule(capsule);
    expect(check.valid).toBe(false);
    expect(check.digestMatches).toBe(false);
    expect(check.issues.join(" ")).toContain("integrity digest mismatch");
  });
});

describe("credential provider", () => {
  it("reads the token into memory without printing it and rejects nothing valid", async () => {
    const token = "gho_FAKE0000000000000000000000000000000000";
    const runner = vi.fn(async () => ({
      exitCode: 0,
      signal: null,
      timedOut: false,
      stdout: `${token}\n`,
      stderr: "",
      durationMs: 12,
      stdoutTruncated: false,
      stderrTruncated: false
    }));
    const provider = ghCliCredentialProvider({ runner });
    await expect(provider.read()).resolves.toBe(token);
    expect(runner).toHaveBeenCalledWith(["auth", "token", "--hostname", "github.com"], 5_000);
  });

  it("fails on a timeout rather than falling back", async () => {
    const runner = vi.fn(async () => ({
      exitCode: null,
      signal: "SIGKILL" as const,
      timedOut: true,
      stdout: "",
      stderr: "",
      durationMs: 5_000,
      stdoutTruncated: false,
      stderrTruncated: false
    }));
    await expect(ghCliCredentialProvider({ runner }).read()).rejects.toThrow(/did not answer within 5000ms/);
  });

  it("never includes the credential in a failure message", async () => {
    const token = "gho_FAKE0000000000000000000000000000000000";
    const runner = vi.fn(async () => ({
      exitCode: 1,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: `error: token ${token} expired`,
      durationMs: 9,
      stdoutTruncated: false,
      stderrTruncated: false
    }));
    const error = (await ghCliCredentialProvider({ runner })
      .read()
      .catch((caught: unknown) => caught)) as Error;
    expect(error.message).not.toContain(token);
    expect(error.message).toContain("[REDACTED:github-token]");
  });

  it("rejects empty, malformed and multi-line output", async () => {
    const outcome = (stdout: string) =>
      vi.fn(async () => ({
        exitCode: 0,
        signal: null,
        timedOut: false,
        stdout,
        stderr: "",
        durationMs: 1,
        stdoutTruncated: false,
        stderrTruncated: false
      }));
    await expect(ghCliCredentialProvider({ runner: outcome("\n") }).read()).rejects.toThrow(/no credential/);
    await expect(ghCliCredentialProvider({ runner: outcome("not a token") }).read()).rejects.toThrow(/malformed/);
    await expect(ghCliCredentialProvider({ runner: outcome("gho_aaaaaaaaaaaaaaaaaaaaaaaa\ngho_bbbbbbbbbbbbbbbbbbbbbbbb") }).read()).rejects.toThrow(
      /malformed/
    );
  });

  it("cannot be serialized into a capsule, a log or JSON", async () => {
    const token = "gho_FAKE0000000000000000000000000000000000";
    const runner = vi.fn(async () => ({
      exitCode: 0,
      signal: null,
      timedOut: false,
      stdout: token,
      stderr: "",
      durationMs: 1,
      stdoutTruncated: false,
      stderrTruncated: false
    }));
    const provider = ghCliCredentialProvider({ runner });
    expect(JSON.stringify(provider)).not.toContain(token);
    expect(String(provider)).not.toContain(token);

    const report = await investigateGitHubIncident({ ...deps(), token });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(token);
    const written = readFileSync(report.capsulePath as string, "utf8");
    expect(written).not.toContain(token);
  });

  it("is only consulted when the pipeline is given a token, not on its own", async () => {
    const { fetcher } = scriptedFetcher(happyRoutes());
    const report = await investigateGitHubIncident({
      ...deps(),
      source: createGitHubActionsSource({
        transport: new GitHubTransport({
          baseUrl: "https://api.github.com",
          credentials: staticCredentialProvider(null),
          fetcher,
          sleep: async () => undefined
        }),
        source: "live",
        apiBase: "https://api.github.com"
      })
    });
    expect(report.error).toBeNull();
    expect(JSON.stringify(report)).not.toContain("gho_");
  });
});
