import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InfrastructureFailure } from "../src/execution/docker/args.js";
import type { ProcessOutcome } from "../src/execution/docker/process.js";
import {
  BASE_SHA,
  COMMIT_SHA_PATTERN,
  RepairVerificationError,
  artifactDigest,
  assertCommitSha,
  assertCompleteEvidence,
  assertImmutableImageDigest,
  buildInvestigationRequest,
  buildSecurityArgs,
  buildVerificationArtifact,
  repairRepositoryPath,
  runVerifyRepair,
  writeArtifactFile,
  summarizeFailureMessage,
  summarizeRuns,
  verificationFileName
} from "../scripts/verify-repair.js";

/**
 * These tests drive `runVerifyRepair` through its injected seams. The Docker adapter is a double,
 * so passing here proves the orchestration and validation logic is correct — it never proves that a
 * real container executed. Only a real run against a real daemon can show that.
 */

const REPAIRED_SHA = "b".repeat(40);
const IMAGE_ID = `sha256:${"a".repeat(64)}`;
const FORBIDDEN = ["--privileged", "--network=host", "--pid=host"];

function outcome(partial: Partial<ProcessOutcome> = {}): ProcessOutcome {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    stdout: "",
    stderr: "",
    durationMs: 1,
    stdoutTruncated: false,
    stderrTruncated: false,
    ...partial
  };
}

function fakeDocker(overrides: { info?: ProcessOutcome; inspect?: ProcessOutcome } = {}) {
  return vi.fn(async (argv: readonly string[]) => {
    if (argv[0] === "info") return overrides.info ?? outcome({ stdout: "25.0.9|arm64\n" });
    if (argv[0] === "image" && argv[1] === "inspect") {
      return overrides.inspect ?? outcome({ stdout: `none|${IMAGE_ID}|linux/arm64\n` });
    }
    throw new Error(`unexpected docker command: ${argv.join(" ")}`);
  });
}

function runs(overrides: { real?: boolean; baseOutcome?: string; prOutcome?: string } = {}) {
  const real = overrides.real ?? true;
  const make = (role: "base" | "pr", repetition: number, outcomeValue: string, sha: string) => ({
    runId: `${role}-${repetition}`,
    role,
    commitSha: sha,
    repetition,
    exitCode: 0,
    outcome: outcomeValue,
    durationMs: 10,
    executionMode: real ? "real" : "simulated",
    failureSignatures: []
  });
  return [
    make("base", 1, overrides.baseOutcome ?? "passed", BASE_SHA),
    make("base", 2, overrides.baseOutcome ?? "passed", BASE_SHA),
    make("pr", 1, overrides.prOutcome ?? "passed", REPAIRED_SHA),
    make("pr", 2, overrides.prOutcome ?? "passed", REPAIRED_SHA)
  ];
}

const scratchDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (scratchDirs.length > 0) {
    rmSync(scratchDirs.pop() as string, { recursive: true, force: true });
  }
});

function fakeAdapter() {
  const scratchRoot = mkdtempSync(join(tmpdir(), "verify-repair-test-"));
  scratchDirs.push(scratchRoot);
  return {
    adapter: {} as never,
    digest: IMAGE_ID,
    scratchRoot,
    snapshots: {
      base: { root: join(scratchRoot, "base"), fileCount: 12 },
      pr: { root: join(scratchRoot, "pr"), fileCount: 13 }
    }
  };
}

function harness(
  options: {
    docker?: ReturnType<typeof fakeDocker>;
    snapshots?: unknown;
    investigated?: () => Promise<unknown>;
    write?: (dir: string, name: string, body: string) => string;
  } = {}
) {
  const lines: string[] = [];
  const errors: string[] = [];
  const written: { name: string; body: string }[] = [];
  const adapter = fakeAdapter();
  const created = options.snapshots === undefined ? adapter : { ...adapter, snapshots: options.snapshots };

  return {
    lines,
    errors,
    written,
    call: () =>
      runVerifyRepair({
        env: { GATEKEEPER_REPAIR_REPO: "/tmp/repo" },
        argv: ["node", "verify-repair.ts", REPAIRED_SHA],
        dockerRunner: options.docker ?? fakeDocker(),
        createAdapter: (async () => created) as never,
        investigate: (options.investigated ??
          (async () => ({
            evidence: { runs: runs(), environment: { os: "darwin" } },
            diagnosis: { classification: "repair-confirmed", summary: "fixed", base: {}, pr: {} }
          }))) as never,
        writeArtifact:
          options.write ??
          ((_dir: string, name: string, body: string) => {
            written.push({ name, body });
            return `/tmp/${name}`;
          }),
        log: (line) => lines.push(line),
        logError: (line) => errors.push(line)
      })
  };
}

describe("input validation", () => {
  it("accepts only a full lowercase commit sha", () => {
    expect(assertCommitSha(REPAIRED_SHA)).toBe(REPAIRED_SHA);
    expect(COMMIT_SHA_PATTERN.test(REPAIRED_SHA)).toBe(true);
    for (const bad of ["", "abc", REPAIRED_SHA.toUpperCase(), `${REPAIRED_SHA}0`]) {
      expect(() => assertCommitSha(bad)).toThrow(RepairVerificationError);
    }
  });

  it("refuses a mutable image reference and non-diagnostic digests", () => {
    expect(assertImmutableImageDigest(IMAGE_ID)).toBe(IMAGE_ID);
    for (const bad of [undefined, "", "sha256:", "sha256:abc", "docker.io/x:latest"]) {
      expect(() => assertImmutableImageDigest(bad)).toThrow(RepairVerificationError);
    }
  });

  it("requires the clone path and resolves it to an absolute path", () => {
    expect(() => repairRepositoryPath({})).toThrow(RepairVerificationError);
    expect(() => repairRepositoryPath({ GATEKEEPER_REPAIR_REPO: "" })).toThrow(RepairVerificationError);
    expect(repairRepositoryPath({ GATEKEEPER_REPAIR_REPO: "/tmp/repo" })).toBe("/tmp/repo");
  });

  it("rejects incomplete snapshot evidence", () => {
    expect(() => assertCompleteEvidence({})).toThrow(RepairVerificationError);
    expect(() => assertCompleteEvidence({ base: { fileCount: 1 } })).toThrow(/pr snapshot/);
    expect(() => assertCompleteEvidence({ base: {}, pr: {} })).toThrow(/base snapshot/);
    expect(() => assertCompleteEvidence({ base: { fileCount: 1 }, pr: { fileCount: 2 } })).not.toThrow();
  });
});

describe("docker argument construction", () => {
  it("builds a hardened invocation from the brief's own argument builder", () => {
    const args = buildSecurityArgs(IMAGE_ID, "/tmp/snapshot");
    const text = args.join(" ");
    expect(args[0]).toBe("run");
    expect(text).toContain("--network none");
    expect(text).toContain("--read-only");
    expect(text).toContain("--user 1000:1000");
    expect(text).toContain(`type=bind,source=/tmp/snapshot,target=/work,readonly`);
    expect(text).toContain(IMAGE_ID);
    for (const flag of FORBIDDEN) expect(args).not.toContain(flag);
  });

  it("still refuses a mutable digest at the argument layer", () => {
    expect(() => buildSecurityArgs("docker.io/x:latest", "/tmp/s")).toThrow();
  });
});

describe("result comparison", () => {
  it("verifies only when both roles passed twice on two real commits", () => {
    const summary = summarizeRuns(runs());
    expect(summary).toMatchObject({ basePassed: 2, prPassed: 2, allReal: true, distinctCommits: 2, verified: true });
  });

  it("fails when a repetition failed", () => {
    expect(summarizeRuns(runs({ prOutcome: "failed" })).verified).toBe(false);
  });

  it("fails when any run was simulated", () => {
    const summary = summarizeRuns(runs({ real: false }));
    expect(summary.allReal).toBe(false);
    expect(summary.verified).toBe(false);
  });

  it("fails on an empty run list rather than vacuously passing", () => {
    const summary = summarizeRuns([]);
    expect(summary.verified).toBe(false);
    expect(summary.allReal).toBe(false);
  });

  it("fails when both roles ran the same commit", () => {
    const same = runs().map((r) => ({ ...r, commitSha: BASE_SHA }));
    expect(summarizeRuns(same).distinctCommits).toBe(1);
    expect(summarizeRuns(same).verified).toBe(false);
  });

  it("names the counts it actually saw in the failure message", () => {
    const message = summarizeFailureMessage(summarizeRuns(runs({ baseOutcome: "failed" })));
    expect(message).toContain("base=0/2");
    expect(message).toContain("pr=2/2");
  });
});

describe("artifact generation", () => {
  const request = buildInvestigationRequest(IMAGE_ID, REPAIRED_SHA);

  it("pins both revisions and the resolved digest into the request", () => {
    expect(request.baseCommit.sha).toBe(BASE_SHA);
    expect(request.prCommit.sha).toBe(REPAIRED_SHA);
    expect(request.profile.container?.digest).toBe(IMAGE_ID);
    expect(request.profile.repetitions).toBe(2);
  });

  it("records the exact security surface that ran, not a description of it", () => {
    const artifact = buildVerificationArtifact({
      investigationId: "inv-1",
      resolvedDigest: IMAGE_ID,
      architecture: "arm64",
      repairedSha: REPAIRED_SHA,
      profile: request.profile,
      securityArgs: buildSecurityArgs(IMAGE_ID, "/tmp/s"),
      snapshotFileCounts: { base: 1, pr: 2 },
      evidence: { runs: runs(), environment: { os: "darwin" } },
      diagnosis: { classification: "repair-confirmed", summary: "s", base: {}, pr: {} },
      generatedAt: "2026-01-01T00:00:00.000Z"
    });
    expect(artifact.image.digest).toBe(IMAGE_ID);
    expect(artifact.revisions.repairedCandidate.sha).toBe(REPAIRED_SHA);
    expect(artifact.containers.securityArgs).toEqual(buildSecurityArgs(IMAGE_ID, "/tmp/s"));
    expect(artifact.runs).toHaveLength(4);
    expect(artifact.runs[0]).toMatchObject({ runId: "base-1", role: "base", repetition: 1 });
  });

  it("derives a stable digest and a filesystem-safe name from the serialized artifact", () => {
    const serialized = JSON.stringify({ a: 1 });
    const digest = artifactDigest(serialized);
    expect(digest).toBe(artifactDigest(serialized));
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(verificationFileName(digest)).toBe(`verification-${digest.slice(7, 23)}.json`);
    expect(artifactDigest(JSON.stringify({ a: 2 }))).not.toBe(digest);
  });
});

describe("artifact writing", () => {
  it("creates the directory and writes the body verbatim, returning the path", () => {
    const root = mkdtempSync(join(tmpdir(), "artifact-write-test-"));
    scratchDirs.push(root);
    const target = writeArtifactFile(join(root, "nested", "dir"), "verification-abc.json", '{"a":1}\n');

    expect(target).toBe(join(root, "nested", "dir", "verification-abc.json"));
    expect(readFileSync(target, "utf8")).toBe('{"a":1}\n');
  });
});

describe("execution orchestration", () => {
  it("completes a valid run, writes the artifact and exits 0", async () => {
    const h = harness();
    await expect(h.call()).resolves.toBe(0);
    expect(h.written).toHaveLength(1);
    expect(h.written[0]!.name).toMatch(/^verification-[0-9a-f]{16}\.json$/);
    expect(JSON.parse(h.written[0]!.body).runs).toHaveLength(4);
    expect(h.lines.join("\n")).toContain("VERIFIED");
    expect(h.errors).toEqual([]);
  });

  it("fails with a reason when docker is unavailable", async () => {
    const h = harness({ docker: fakeDocker({ info: outcome({ exitCode: 1, stderr: "Cannot connect" }) }) });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("[FAIL] docker is unavailable");
    expect(h.written).toEqual([]);
  });

  it("fails when the image does not resolve to an immutable digest", async () => {
    const h = harness({ docker: fakeDocker({ inspect: outcome({ stdout: "none|sha256:short|linux/arm64\n" }) }) });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("[FAIL]");
  });

  it("surfaces a docker timeout as an infrastructure failure, not a pass", async () => {
    const h = harness({ docker: fakeDocker({ info: outcome({ timedOut: true }) }) });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("timed out");
  });

  it("reports an infrastructure failure raised inside the adapter", async () => {
    const h = harness({
      docker: fakeDocker({
        inspect: outcome({ exitCode: 1, stderr: "no such image" })
      })
    });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("[FAIL]");
  });

  it("refuses to continue when snapshot evidence is incomplete", async () => {
    const h = harness({ snapshots: { base: { root: "/tmp/b", fileCount: 1 } } });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("incomplete evidence");
    expect(h.written).toEqual([]);
  });

  it("fails a run whose repetitions did not all pass", async () => {
    const h = harness({
      investigated: async () => ({
        evidence: { runs: runs({ prOutcome: "failed" }), environment: {} },
        diagnosis: { classification: "no-repair", summary: "s", base: {}, pr: {} }
      })
    });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("expected 2/2 base and 2/2 repaired");
    // The artifact is still written: the evidence of the failure is the point.
    expect(h.written).toHaveLength(1);
  });

  it("fails a run where a container was simulated", async () => {
    const h = harness({
      investigated: async () => ({
        evidence: { runs: runs({ real: false }), environment: {} },
        diagnosis: { classification: "repair-confirmed", summary: "s", base: {}, pr: {} }
      })
    });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("real=false");
  });

  it("propagates a genuine bug instead of reporting it as a verification failure", async () => {
    const h = harness({
      investigated: async () => {
        throw new TypeError("boom");
      }
    });
    await expect(h.call()).rejects.toThrow("boom");
  });

  it("stops on a bad commit sha before touching docker", async () => {
    const docker = fakeDocker();
    const errors: string[] = [];
    const code = await runVerifyRepair({
      env: { GATEKEEPER_REPAIR_REPO: "/tmp/repo" },
      argv: ["node", "verify-repair.ts", "not-a-sha"],
      dockerRunner: docker,
      log: () => {},
      logError: (line) => errors.push(line)
    });
    expect(code).toBe(1);
    expect(docker).not.toHaveBeenCalled();
    expect(errors.join("\n")).toContain("<repaired-commit-sha>");
  });

  it("stops when the clone path is unset", async () => {
    const docker = fakeDocker();
    const code = await runVerifyRepair({
      env: {},
      argv: ["node", "verify-repair.ts", REPAIRED_SHA],
      dockerRunner: docker,
      log: () => {},
      logError: () => {}
    });
    expect(code).toBe(1);
    expect(docker).not.toHaveBeenCalled();
  });

  it("treats an InfrastructureFailure as a reported failure, not a crash", async () => {
    const h = harness({
      investigated: async () => {
        throw new InfrastructureFailure("container start failed");
      }
    });
    await expect(h.call()).resolves.toBe(1);
    expect(h.errors.join("\n")).toContain("container start failed");
  });
});
