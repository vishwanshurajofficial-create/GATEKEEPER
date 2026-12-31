#!/usr/bin/env node
// Developer entry point: run a deterministic simulated investigation, or verify a capsule.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { buildReplayCapsule, serializeCapsule, verifyReplayCapsule } from "../src/capsule.js";
import { DEFAULT_SCENARIO_ID, isDirectExecution } from "../src/cli-support.js";
import { buildInvestigationId, runInvestigation } from "../src/orchestrator.js";
import { renderInvestigation, renderJsonReport, renderVerification, missionVerdict, VERDICT_EXIT_CODE, type ReportContext } from "../src/render.js";
import { SCENARIOS, getScenario } from "../src/execution/scenarios.js";
import { createSimulatedAdapter } from "../src/execution/simulated.js";
import { requestForScenario } from "../src/scenario-request.js";
import { fixedClock, systemClock, type DiagnosisClassification, type ExecutionProfile, type InvestigationRequest } from "../src/domain.js";
import { assertInvestigationRequest, ValidationError } from "../src/validate.js";
import { createDockerExecutionAdapter, cleanupSnapshots } from "../src/execution/docker/adapter.js";
import { defaultGitRunner, dockerBinary, probeDocker, resolveImageDigest, type CommandRunner } from "../src/execution/docker/cli.js";
import { runProcess } from "../src/execution/docker/process.js";
import { DEFAULT_CONTAINER_LIMITS } from "../src/execution/docker/args.js";
import { fetchPrMetadata, type PrMetadata } from "../src/github/pr.js";
import { isolatePrRepository, type IsolatedPrRepository } from "../src/github/checkout.js";

/** Simulated runs use a fixed clock so the same scenario always seals to the same capsule. */
export const SIMULATED_CLOCK_ORIGIN = "2026-01-01T00:00:00.000Z";

export interface InvestigationRunResult {
  readonly capsulePath: string;
  readonly digest: string;
  readonly classification: string;
  readonly report: string;
  readonly jsonReport?: string;
}

/**
 * Runs one simulated investigation end to end and writes its Replay Capsule.
 * `request` defaults to the scenario-derived request; tests pass a mutated copy.
 */
export async function investigateSimulated(options: {
  scenarioId: string;
  outDir: string;
  request?: InvestigationRequest;
}): Promise<InvestigationRunResult> {
  const scenario = getScenario(options.scenarioId);
  const clock = fixedClock(SIMULATED_CLOCK_ORIGIN);
  const request = options.request ?? requestForScenario(scenario);
  const investigationId = buildInvestigationId({
    repository: request.repository,
    baseSha: request.baseCommit.sha,
    prSha: request.prCommit.sha,
    profileId: request.profile.profileId,
    createdAt: clock.at(0)
  });
  const { evidence, diagnosis } = await runInvestigation(request, {
    adapter: createSimulatedAdapter(scenario, clock),
    clock,
    investigationId
  });
  const capsule = buildReplayCapsule(evidence, diagnosis);
  mkdirSync(options.outDir, { recursive: true });
  const capsulePath = join(options.outDir, `${capsule.capsuleId}.json`);
  writeFileSync(capsulePath, serializeCapsule(capsule), "utf8");
  return {
    capsulePath,
    digest: capsule.integrity.digest,
    classification: diagnosis.classification,
    report: renderInvestigation(evidence, diagnosis, capsule, capsulePath)
  };
}

/** Hardened, single-image execution for a real repository: one container per repetition, pinned digest. */
export const DEFAULT_IMAGE_REFERENCE = "gatekeeper-vitest-runner:2.0.0";
export const DEFAULT_REPETITIONS = 2;
export const DEFAULT_TIMEOUT_SECONDS = 120;

/** Docker CLI runner: no host environment is forwarded beyond PATH. */
export const DOCKER_RUNNER: CommandRunner = (argv: readonly string[], timeoutMs: number) =>
  runProcess([dockerBinary(), ...argv], { timeoutMs });

/** Writes the sealed capsule plus the machine-readable JSON and human-readable Markdown reports. */
export function writeReports(
  context: ReportContext,
  outDir: string
): { capsulePath: string; digest: string; jsonReport: string; markdownReport: string } {
  const { evidence, diagnosis, capsule, capsulePath } = context;
  mkdirSync(outDir, { recursive: true });
  const jsonReport = renderJsonReport(context);
  const markdownReport = renderInvestigation(evidence, diagnosis, capsule, capsulePath);
  const capsuleFile = join(outDir, `${capsule.capsuleId}.json`);
  const jsonFile = join(outDir, `${capsule.capsuleId}.report.json`);
  const mdFile = join(outDir, `${capsule.capsuleId}.report.md`);
  writeFileSync(capsuleFile, serializeCapsule(capsule), "utf8");
  writeFileSync(jsonFile, jsonReport, "utf8");
  writeFileSync(mdFile, markdownReport, "utf8");
  return { capsulePath: capsuleFile, digest: capsule.integrity.digest, jsonReport, markdownReport };
}

export interface RealInvestigationOptions {
  readonly repository: string;
  readonly baseSha: string;
  readonly prSha: string;
  readonly command: readonly string[];
  readonly repetitions: number;
  readonly timeoutSeconds: number;
  readonly imageReference: string;
  readonly outDir: string;
  /** Injects the docker runner; defaults to the real CLI runner. Tests supply a fake. */
  readonly dockerRunner?: CommandRunner;
}

/**
 * Runs one real (Docker-backed) investigation end to end and writes its Replay Capsule plus reports.
 * Fails loudly when Docker is unavailable: PR-controlled code never runs on the host and no result
 * is ever fabricated.
 */
export async function investigateReal(options: RealInvestigationOptions): Promise<InvestigationRunResult> {
  const request: InvestigationRequest = assertInvestigationRequest({
    repository: options.repository,
    title: `Real investigation: ${options.baseSha.slice(0, 12)}..${options.prSha.slice(0, 12)}`,
    baseCommit: { repository: options.repository, sha: options.baseSha, ref: "refs/heads/main" },
    prCommit: { repository: options.repository, sha: options.prSha, ref: "refs/heads/pr" },
    profile: {
      profileId: `vitest-node22/${options.imageReference}`,
      language: "typescript",
      testRunner: "vitest",
      argv: [...options.command],
      repetitions: options.repetitions,
      timeoutSeconds: options.timeoutSeconds,
      container: null
    }
  });

  const docker = options.dockerRunner ?? DOCKER_RUNNER;
  const availability = await probeDocker(docker);
  if (!availability.available) {
    throw new Error(
      `Docker is unavailable (${availability.reason ?? "unknown reason"}): cannot execute PR-controlled code without a container.`
    );
  }
  const resolved = await resolveImageDigest(docker, options.imageReference);
  const profile: ExecutionProfile = { ...request.profile, container: { reference: options.imageReference, digest: resolved.digest } };
  const requestWithDigest: InvestigationRequest = { ...request, profile };
  const clock = systemClock;
  const investigationId = buildInvestigationId({
    repository: requestWithDigest.repository,
    baseSha: requestWithDigest.baseCommit.sha,
    prSha: requestWithDigest.prCommit.sha,
    profileId: requestWithDigest.profile.profileId,
    createdAt: clock.at(0)
  });

  let scratchRoot: string | null = null;
  try {
    const created = await createDockerExecutionAdapter({
      repositoryPath: options.repository,
      imageReference: options.imageReference,
      dockerRunner: docker,
      gitRunner: defaultGitRunner,
      runtimeLabel: "node22.15.0+vitest3.2.4",
      baseCommit: requestWithDigest.baseCommit,
      prCommit: requestWithDigest.prCommit,
      limits: DEFAULT_CONTAINER_LIMITS
    });
    scratchRoot = created.scratchRoot;
    const { evidence, diagnosis } = await runInvestigation(requestWithDigest, {
      adapter: created.adapter,
      clock,
      investigationId
    });
    const capsule = buildReplayCapsule(evidence, diagnosis);
    const verification = verifyReplayCapsule(JSON.parse(serializeCapsule(capsule)));
    if (!verification.valid) {
      throw new Error(`sealed capsule failed verification: ${verification.issues.join("; ")}`);
    }
    const { capsulePath, digest } = writeReports(
      { evidence, diagnosis, capsule, capsulePath: join(options.outDir, `${capsule.capsuleId}.json`) },
      options.outDir
    );
    return {
      capsulePath,
      digest,
      classification: diagnosis.classification,
      report: renderInvestigation(evidence, diagnosis, capsule, capsulePath),
      jsonReport: renderJsonReport({ evidence, diagnosis, capsule, capsulePath })
    };
  } finally {
    if (scratchRoot !== null) {
      cleanupSnapshots(scratchRoot);
    }
  }
}

const USAGE = [
  "Usage:",
  "  npm run investigate -- [--scenario <id>] [--out <dir>]",
  "  npm run investigate -- --repository <path> --base <sha> --pr <sha> --command <test command>",
  "  npm run investigate -- --github-pr OWNER/REPO#NUMBER --command <test command>",
  "  npm run investigate -- verify <capsule.json>",
  "  npm run investigate -- scenarios",
  "",
  "Default (--scenario) is SIMULATED: no test suite, Docker container or CI runner is executed.",
  "Real mode (--repository/--base/--pr/--command) runs the identical test command in a hardened",
  "container against both commits and requires Docker. No result is ever fabricated.",
  "GitHub PR mode (--github-pr) resolves base and head commits via `gh`, checks them out into",
  "an isolated temp clone, and runs the same counterfactual investigation. `--command` is",
  "required and is never auto-discovered from PR content.",
  `Scenarios: ${Object.keys(SCENARIOS).join(", ")}`
].join("\n");

interface Args {
  command: "investigate" | "verify" | "scenarios" | "help";
  scenarioId: string;
  outDir: string;
  capsulePath: string | null;
  error: string | null;
  /** Real mode: the repository and both revisions under test. */
  repository: string | null;
  baseSha: string | null;
  prSha: string | null;
  /** GitHub PR reference `OWNER/REPO#NUMBER`; resolves base and head SHAs automatically. */
  githubPr: string | null;
  /** The test command, split on whitespace into argv. */
  testCommand: readonly string[] | null;
  repetitions: number;
  timeoutSeconds: number;
  imageReference: string;
}

export function parseArgs(argv: readonly string[]): Args {
  const args: Args = {
    command: "investigate",
    scenarioId: DEFAULT_SCENARIO_ID,
    outDir: ".gatekeeper/capsules",
    capsulePath: null,
    error: null,
    repository: null,
    baseSha: null,
    prSha: null,
    githubPr: null,
    testCommand: null,
    repetitions: DEFAULT_REPETITIONS,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    imageReference: DEFAULT_IMAGE_REFERENCE
  };
  const rest = [...argv];
  if (rest.length === 0 || rest[0] === "--help" || rest[0] === "-h") {
    args.command = "help";
    return args;
  }
  if (rest[0] === "verify") {
    args.command = "verify";
    args.capsulePath = rest[1] ?? null;
    if (!args.capsulePath) {
      args.error = "verify requires a capsule path";
    }
    return args;
  }
  if (rest[0] === "scenarios") {
    args.command = "scenarios";
    return args;
  }
  const valueFlags = new Set(["--scenario", "--out", "--repository", "--base", "--pr", "--github-pr", "--command", "--repetitions", "--timeout", "--image"]);
  while (rest.length > 0) {
    const flag = rest.shift();
    const value = rest.shift();
    if (!flag?.startsWith("--") || !valueFlags.has(flag)) {
      args.error = `unknown argument '${flag ?? ""}'`;
      return args;
    }
    if (value === undefined || value.startsWith("--")) {
      args.error = `missing value for ${flag}`;
      return args;
    }
    switch (flag) {
      case "--scenario":
        args.scenarioId = value;
        break;
      case "--out":
        args.outDir = value;
        break;
      case "--repository":
        args.repository = value;
        break;
      case "--base":
        args.baseSha = value;
        break;
      case "--pr":
        args.prSha = value;
        break;
      case "--github-pr":
        args.githubPr = value;
        break;
      case "--command":
        args.testCommand = value.split(/\s+/).filter((part) => part !== "");
        break;
      case "--repetitions": {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) {
          args.error = `--repetitions must be a positive integer, got '${value}'`;
          return args;
        }
        args.repetitions = n;
        break;
      }
      case "--timeout": {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) {
          args.error = `--timeout must be a positive number, got '${value}'`;
          return args;
        }
        args.timeoutSeconds = n;
        break;
      }
      case "--image":
        args.imageReference = value;
        break;
    }
  }
  if (args.command === "investigate") {
    const directReal = [args.repository, args.baseSha, args.prSha].some((value) => value !== null);
    const githubReal = args.githubPr !== null;
    if (directReal && githubReal) {
      args.error = "--github-pr cannot be combined with --repository, --base or --pr";
      return args;
    }
    if (githubReal && args.testCommand === null) {
      args.error = "--github-pr requires --command";
      return args;
    }
    if (directReal) {
      const complete = [args.repository, args.baseSha, args.prSha, args.testCommand].every(
        (value) => value !== null
      );
      if (!complete) {
        args.error = "real mode requires --repository, --base, --pr and --command together";
        return args;
      }
    }
  }
  return args;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if (args.error !== null) {
    process.stderr.write(`${args.error}\n\n${USAGE}\n`);
    return 2;
  }
  if (args.command === "help") {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (args.command === "scenarios") {
    process.stdout.write(
      Object.values(SCENARIOS)
        .map((scenario) => `${scenario.id.padEnd(24)}${scenario.description}\n`)
        .join("")
    );
    return 0;
  }
  if (args.command === "verify") {
    const path = resolve(args.capsulePath ?? "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      process.stderr.write(`cannot read capsule ${path}: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    const verification = verifyReplayCapsule(parsed);
    process.stdout.write(renderVerification(path, verification));
    return verification.valid ? 0 : 1;
  }
  if (args.command === "investigate" && (args.repository !== null || args.githubPr !== null)) {
    let run: InvestigationRunResult;
    let prMetadata: PrMetadata | null = null;
    let isolated: IsolatedPrRepository | null = null;
    try {
      let repository: string;
      let baseSha: string;
      let prSha: string;
      if (args.githubPr !== null) {
        prMetadata = await fetchPrMetadata(args.githubPr);
        isolated = await isolatePrRepository({
          owner: prMetadata.owner,
          repo: prMetadata.repo,
          baseSha: prMetadata.baseSha,
          headSha: prMetadata.headSha,
          headRepositoryUrl: prMetadata.headRepositoryUrl
        });
        repository = isolated.repositoryPath;
        baseSha = isolated.baseCommit.sha;
        prSha = isolated.prCommit.sha;
      } else {
        repository = args.repository!;
        baseSha = args.baseSha!;
        prSha = args.prSha!;
      }
      run = await investigateReal({
        repository,
        baseSha,
        prSha,
        command: args.testCommand!,
        repetitions: args.repetitions,
        timeoutSeconds: args.timeoutSeconds,
        imageReference: args.imageReference,
        outDir: args.outDir
      });
      if (prMetadata) {
        const capsuleId = basename(run.capsulePath, ".json");
        const prMetaFile = join(args.outDir, `${capsuleId}.pr-metadata.json`);
        writeFileSync(prMetaFile, JSON.stringify(prMetadata, null, 2), "utf8");
      }
    } catch (error) {
      if (error instanceof ValidationError) {
        process.stderr.write(`invalid request: ${error.message}\n`);
        return 2;
      }
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    } finally {
      if (isolated !== null) {
        isolated.cleanup();
      }
    }
    process.stdout.write(run.report);
    process.stdout.write(`\nJSON report: ${run.jsonReport ? run.capsulePath.replace(/\.json$/, ".report.json") : run.capsulePath}\n`);
    if (prMetadata) {
      const capsuleId = basename(run.capsulePath, ".json");
      process.stdout.write(`PR metadata: ${join(args.outDir, `${capsuleId}.pr-metadata.json`)}\n`);
    }
    return VERDICT_EXIT_CODE[run.classification as DiagnosisClassification] ?? 3;
  }
  try {
    const run = await investigateSimulated({ scenarioId: args.scenarioId, outDir: args.outDir });
    process.stdout.write(run.report);
    return 0;
  } catch (error) {
    if (error instanceof ValidationError) {
      process.stderr.write(`invalid request: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (isDirectExecution(import.meta.url)) {
  process.exitCode = await main();
}
