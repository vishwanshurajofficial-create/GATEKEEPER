import { chmodSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { investigateReal, parseArgs, main } from "../scripts/gatekeeper.js";
import { createFixtureRepository, removeFixtureRepository } from "../scripts/make-fixture-repo.js";
import { verifyReplayCapsule } from "../src/capsule.js";
import type { ProcessOutcome } from "../src/execution/docker/process.js";
import type { CommandRunner } from "../src/execution/docker/cli.js";
import { DEFAULT_IMAGE_REFERENCE } from "../scripts/gatekeeper.js";

const DIGEST = `sha256:${"d".repeat(64)}`;

function okProcess(stdout: string, exitCode: number | null = 0): ProcessOutcome {
  return { exitCode, stdout, stderr: "", timedOut: false, durationMs: 0, signal: null, stdoutTruncated: false, stderrTruncated: false };
}

const VITEST_JSON_BASE = JSON.stringify({
  testResults: [{ name: "cart.test.ts", assertionResults: [{ fullName: "sums line items", status: "passed", failureMessages: [] }] }]
});

const VITEST_JSON_PR_FAIL = JSON.stringify({
  testResults: [{ name: "cart.test.ts", assertionResults: [{ fullName: "applies a flat discount", status: "failed", failureMessages: ["expected 90 to be 95"] }] }]
});

function makeDockerRunner(options: { base?: ProcessOutcome; pr?: ProcessOutcome } = {}): CommandRunner {
  const calls: string[][] = [];
  const runner: CommandRunner & { calls: string[][] } = async (argv: readonly string[], timeoutMs: number): Promise<ProcessOutcome> => {
    calls.push(argv as string[]);
    const verb = argv[0];
    if (verb === "info") {
      return okProcess("27.0.0|arm64");
    }
    if (verb === "image") {
      return okProcess(`none|${DIGEST}|linux/arm64`);
    }
    if (verb === "run") {
      const role = argv.some((arg) => /gatekeeper-base-/.test(arg)) ? "base" : "pr";
      const outcome = role === "base" ? options.base : options.pr;
      if (!outcome) {
        return okProcess(VITEST_JSON_BASE);
      }
      return outcome;
    }
    return okProcess("");
  };
  runner.calls = calls;
  return runner;
}

let tempDirs: string[] = [];
beforeEach(() => {
  tempDirs = [];
});
afterEach(() => {
  for (const dir of tempDirs) {
    removeFixtureRepository(dir);
  }
  tempDirs = [];
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-cli-real-"));
  tempDirs.push(dir);
  return dir;
}

describe("developer CLI real-mode arguments", () => {
  it("parses complete real-mode arguments", () => {
    const args = parseArgs([
      "--repository", "/tmp/repo",
      "--base", "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
      "--pr", "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c",
      "--command", "npx vitest run --reporter=json",
      "--repetitions", "3",
      "--timeout", "60",
      "--image", "gatekeeper-vitest-runner:2.0.0",
      "--out", "/tmp/out"
    ]);
    expect(args.error).toBeNull();
    expect(args.command).toBe("investigate");
    expect(args.repository).toBe("/tmp/repo");
    expect(args.baseSha).toBe("1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d");
    expect(args.prSha).toBe("9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c");
    expect(args.testCommand).toEqual(["npx", "vitest", "run", "--reporter=json"]);
    expect(args.repetitions).toBe(3);
    expect(args.timeoutSeconds).toBe(60);
    expect(args.imageReference).toBe("gatekeeper-vitest-runner:2.0.0");
    expect(args.outDir).toBe("/tmp/out");
  });

  it("rejects incomplete real-mode arguments", () => {
    const args = parseArgs(["--repository", "/tmp/repo", "--base", "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d"]);
    expect(args.error).toContain("requires --repository, --base, --pr and --command together");
  });

  it("rejects unknown real-mode flags", () => {
    const args = parseArgs(["--bogus", "x"]);
    expect(args.error).toContain("unknown argument");
  });
});

describe("real investigation (no Docker daemon required)", () => {
  it("runs the identical command on both commits, seals a capsule and reports REGRESSION_INTRODUCED", async () => {
    const dir = tempDir();
    const outDir = join(dir, "out");
    const fixture = createFixtureRepository();
    tempDirs.push(fixture.path);

    const docker = makeDockerRunner({
      base: okProcess(VITEST_JSON_BASE, 0),
      pr: okProcess(VITEST_JSON_PR_FAIL, 1)
    });

    const run = await investigateReal({
      repository: fixture.path,
      baseSha: fixture.baseSha,
      prSha: fixture.prSha,
      command: ["npx", "vitest", "run", "--reporter=json"],
      repetitions: 2,
      timeoutSeconds: 120,
      imageReference: DEFAULT_IMAGE_REFERENCE,
      outDir,
      dockerRunner: docker
    });

    expect(run.classification).toBe("pr_regression");
    expect(run.digest).toMatch(/^[0-9a-f]{64}$/);

    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    const verification = verifyReplayCapsule(capsule);
    expect(verification.valid).toBe(true);
    expect(verification.digestMatches).toBe(true);
    expect(verification.diagnosisReproducible).toBe(true);

    const baseName = capsule.capsuleId;
    expect(readFileSync(join(outDir, `${baseName}.report.json`), "utf8")).toContain("REGRESSION_INTRODUCED");
    expect(readFileSync(join(outDir, `${baseName}.report.md`), "utf8")).toContain("REGRESSION_INTRODUCED");

    const jsonReport = JSON.parse(readFileSync(join(outDir, `${baseName}.report.json`), "utf8"));
    expect(jsonReport.verdict).toBe("REGRESSION_INTRODUCED");
    expect(jsonReport.classification).toBe("pr_regression");
    expect(jsonReport.command.argv).toEqual(["npx", "vitest", "run", "--reporter=json"]);
    expect(jsonReport.base.passed).toBe(2);
    expect(jsonReport.pr.failed).toBe(2);
    expect(jsonReport.base.failureSignatureIds).toEqual([]);
    expect(jsonReport.pr.failureSignatureIds.length).toBeGreaterThan(0);
    expect(jsonReport.integrityDigest).toBe(capsule.integrity.digest);

    expect(capsule.evidence.runs).toHaveLength(4);
    for (const runEntry of capsule.evidence.runs) {
      expect(runEntry.argv).toEqual(["npx", "vitest", "run", "--reporter=json"]);
      expect(runEntry.commitSha).toBe(runEntry.role === "base" ? fixture.baseSha : fixture.prSha);
    }
    const runner = docker as unknown as { calls: string[][] };
    expect(runner.calls.some((argv) => argv[0] === "run")).toBe(true);
  });

  it("reports INCONCLUSIVE when a repetition does not complete", async () => {
    const dir = tempDir();
    const outDir = join(dir, "out");
    const fixture = createFixtureRepository();
    tempDirs.push(fixture.path);

    const docker = makeDockerRunner({
      base: okProcess(VITEST_JSON_BASE, 0),
      pr: okProcess("", null)
    });

    const run = await investigateReal({
      repository: fixture.path,
      baseSha: fixture.baseSha,
      prSha: fixture.prSha,
      command: ["npx", "vitest", "run", "--reporter=json"],
      repetitions: 2,
      timeoutSeconds: 120,
      imageReference: DEFAULT_IMAGE_REFERENCE,
      outDir,
      dockerRunner: docker
    });

    expect(run.classification).toBe("inconclusive");
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    const verification = verifyReplayCapsule(capsule);
    expect(verification.valid).toBe(true);
    const jsonReport = JSON.parse(readFileSync(join(outDir, `${capsule.capsuleId}.report.json`), "utf8"));
    expect(jsonReport.verdict).toBe("INCONCLUSIVE");
  });

  it("fails fast with a clear error when Docker is unavailable", async () => {
    const dir = tempDir();
    const outDir = join(dir, "out");
    const fixture = createFixtureRepository();
    tempDirs.push(fixture.path);

    const failing = async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "Cannot connect to the Docker daemon",
      timedOut: false,
      durationMs: 0,
      stdoutTruncated: false,
      stderrTruncated: false
    });
    await expect(
      investigateReal({
        repository: fixture.path,
        baseSha: fixture.baseSha,
        prSha: fixture.prSha,
        command: ["npx", "vitest", "run", "--reporter=json"],
        repetitions: 2,
        timeoutSeconds: 120,
        imageReference: DEFAULT_IMAGE_REFERENCE,
        outDir,
        dockerRunner: failing as unknown as CommandRunner
      })
    ).rejects.toThrow(/Docker is unavailable/);
  });
});

describe("developer entry point main (real mode)", () => {
  it("exits non-zero when real mode is requested but Docker is unavailable", async () => {
    const dir = tempDir();
    const outDir = join(dir, "out");
    const fixture = createFixtureRepository();
    tempDirs.push(fixture.path);

    const fakeBin = join(dir, "fake-docker");
    writeFileSync(
      fakeBin,
      `#!/bin/sh\necho "Cannot connect to the Docker daemon" >&2\nexit 1\n`,
      "utf8"
    );
    chmodSync(fakeBin, constants.X_OK);

    const origBin = process.env.GATEKEEPER_DOCKER_BIN;
    process.env.GATEKEEPER_DOCKER_BIN = fakeBin;

    const orig = process.stdout.write;
    const written: string[] = [];
    process.stdout.write = ((chunk) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      const code = await main([
        "--repository", fixture.path,
        "--base", fixture.baseSha,
        "--pr", fixture.prSha,
        "--command", "npx vitest run --reporter=json",
        "--out", outDir
      ]);
      expect(code).toBe(1);
    } finally {
      process.stdout.write = orig;
      if (origBin === undefined) {
        delete process.env.GATEKEEPER_DOCKER_BIN;
      } else {
        process.env.GATEKEEPER_DOCKER_BIN = origBin;
      }
    }
  });

  it("exits non-zero with usage on an invalid argument", async () => {
    expect(await main(["--nope", "x"])).toBe(2);
  });
});
