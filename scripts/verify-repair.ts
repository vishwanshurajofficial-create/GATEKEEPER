#!/usr/bin/env node
/**
 * Mission 007B — verify the reviewed PR repair in hardened containers only.
 *
 * This is NOT the acceptance sequence: it builds no image, pins no new digest and writes no
 * Replay Capsule. It reuses the existing adapter against one already-installed image and records
 * the outcome to the gitignored `.gatekeeper/repair-verification/` directory.
 *
 *   npx tsx scripts/verify-repair.ts <repaired-commit-sha>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256Hex } from "../src/canonical.js";
import { isDirectExecution } from "../src/cli-support.js";
import { buildInvestigationId, runInvestigation } from "../src/orchestrator.js";
import { cleanupSnapshots, createDockerExecutionAdapter } from "../src/execution/docker/adapter.js";
import { defaultGitRunner, probeDocker, resolveImageDigest, type CommandRunner } from "../src/execution/docker/cli.js";
import {
  DEFAULT_CONTAINER_LIMITS,
  InfrastructureFailure,
  assertNoForbiddenFlags,
  buildDockerRunArgs
} from "../src/execution/docker/args.js";
import { runProcess } from "../src/execution/docker/process.js";
import { systemClock, type InvestigationRequest } from "../src/domain.js";
import { FIXTURE_ARGV, IMAGE_REFERENCE, RUNTIME_LABEL } from "./docker-acceptance.js";

export const REPOSITORY = "vishwanshurajofficial-create/gatekeeper-vitest-demo";
export const BASE_SHA = "30f79e622a26b93f68d5baec93dffbebb2cdd389";
export const OUT_DIR = resolve(".gatekeeper/repair-verification");
export const CONTAINER_NAME = "gatekeeper-repair-verification";

export const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
export const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** Raised for every condition the operator must fix before a run can start. */
export class RepairVerificationError extends Error {
  override readonly name = "RepairVerificationError";
}

export function assertCommitSha(sha: string): string {
  if (!COMMIT_SHA_PATTERN.test(sha)) {
    throw new RepairVerificationError(`usage: verify-repair.ts <repaired-commit-sha> (got '${sha}')`);
  }
  return sha;
}

/** A tag can be repointed; a digest cannot. Anything else is refused before a container starts. */
export function assertImmutableImageDigest(digest: string | undefined): string {
  if (!digest || !IMAGE_DIGEST_PATTERN.test(digest)) {
    throw new RepairVerificationError(`${IMAGE_REFERENCE} does not resolve to an immutable digest`);
  }
  return digest;
}

export function repairRepositoryPath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.GATEKEEPER_REPAIR_REPO;
  if (!configured) {
    throw new RepairVerificationError("set GATEKEEPER_REPAIR_REPO to the local clone holding both commits");
  }
  return resolve(configured);
}

export interface RunSummaryInput {
  readonly role: string;
  readonly outcome: string;
  readonly executionMode: string;
  readonly commitSha: string;
}

export interface RunSummary {
  readonly basePassed: number;
  readonly prPassed: number;
  readonly allReal: boolean;
  readonly distinctCommits: number;
  readonly verified: boolean;
}

/**
 * The acceptance criterion: both revision roles passed every repetition, every run really executed,
 * and the two roles used two distinct commits. A short or empty run list fails every clause.
 */
export function summarizeRuns(runs: readonly RunSummaryInput[]): RunSummary {
  const basePassed = runs.filter((r) => r.role === "base" && r.outcome === "passed").length;
  const prPassed = runs.filter((r) => r.role === "pr" && r.outcome === "passed").length;
  const allReal = runs.length > 0 && runs.every((r) => r.executionMode === "real");
  const distinctCommits = new Set(runs.map((r) => r.commitSha)).size;
  return {
    basePassed,
    prPassed,
    allReal,
    distinctCommits,
    verified: basePassed === 2 && prPassed === 2 && allReal && distinctCommits === 2
  };
}

export function summarizeFailureMessage(summary: RunSummary): string {
  return (
    `expected 2/2 base and 2/2 repaired; got base=${summary.basePassed}/2 pr=${summary.prPassed}/2 ` +
    `real=${summary.allReal}`
  );
}

/** Evidence the artifact cannot be written without; anything missing is a hard failure. */
export function assertCompleteEvidence(evidence: { base?: { fileCount?: number }; pr?: { fileCount?: number } }): void {
  for (const key of ["base", "pr"] as const) {
    const snapshot = evidence[key];
    if (!snapshot || typeof snapshot.fileCount !== "number") {
      throw new RepairVerificationError(`incomplete evidence: ${key} snapshot was not recorded`);
    }
  }
}

export function artifactDigest(serialized: string): string {
  return `sha256:${sha256Hex(serialized)}`;
}

export function verificationFileName(digest: string): string {
  return `verification-${digest.slice(7, 23)}.json`;
}

/** The security surface that ran, not a description of it: the adapter's own argument builder. */
export function buildSecurityArgs(imageDigest: string, snapshotDir: string): string[] {
  const args = buildDockerRunArgs({
    imageDigest,
    snapshotDir,
    containerName: CONTAINER_NAME,
    argv: [...FIXTURE_ARGV],
    limits: DEFAULT_CONTAINER_LIMITS
  });
  assertNoForbiddenFlags(args);
  return args;
}

export function buildInvestigationRequest(resolvedDigest: string, repairedSha: string): InvestigationRequest {
  return {
    repository: REPOSITORY,
    title: "Local candidate verification of the discount repair",
    baseCommit: { repository: REPOSITORY, sha: BASE_SHA, ref: "refs/heads/main" },
    prCommit: { repository: REPOSITORY, sha: repairedSha, ref: "local/candidate" },
    profile: {
      profileId: "vitest-basic",
      language: "typescript",
      testRunner: "vitest",
      argv: [...FIXTURE_ARGV],
      repetitions: 2,
      timeoutSeconds: 120,
      container: { reference: IMAGE_REFERENCE, digest: resolvedDigest }
    }
  };
}

export interface ArtifactInput {
  readonly investigationId: string;
  readonly resolvedDigest: string;
  readonly architecture?: string | null;
  readonly repairedSha: string;
  readonly profile: InvestigationRequest["profile"];
  readonly securityArgs: string[];
  readonly snapshotFileCounts: { base: number; pr: number };
  readonly evidence: { runs: readonly RunSummaryInput[]; environment: unknown };
  readonly diagnosis: { classification: string; summary: string; base: unknown; pr: unknown };
  readonly generatedAt?: string;
}

export function buildVerificationArtifact(input: ArtifactInput) {
  return {
    kind: "local-candidate-verification" as const,
    note: "Not a published GitHub PR repair. Both revisions were executed from local commits in one image, on this host.",
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    investigationId: input.investigationId,
    repository: REPOSITORY,
    image: { reference: IMAGE_REFERENCE, digest: input.resolvedDigest, architecture: input.architecture },
    revisions: {
      base: BASE_SHA,
      repairedCandidate: { sha: input.repairedSha, identity: "local-only commit; remote PR branch unmodified" }
    },
    profile: input.profile,
    containers: {
      securityArgs: input.securityArgs,
      limits: DEFAULT_CONTAINER_LIMITS,
      snapshotFileCounts: input.snapshotFileCounts
    },
    runs: input.evidence.runs.map((run) => {
      const full = run as RunSummaryInput & Record<string, unknown>;
      return {
        runId: full.runId,
        role: run.role,
        commitSha: run.commitSha,
        repetition: full.repetition,
        exitCode: full.exitCode,
        outcome: run.outcome,
        durationMs: full.durationMs,
        executionMode: run.executionMode,
        failureSignatures: full.failureSignatures
      };
    }),
    environment: input.evidence.environment,
    diagnosis: {
      classification: input.diagnosis.classification,
      summary: input.diagnosis.summary,
      base: input.diagnosis.base,
      pr: input.diagnosis.pr
    }
  };
}

export interface VerifyRepairDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly argv?: readonly string[];
  /** Injected in tests; the default shells out to the real Docker CLI. */
  readonly dockerRunner?: CommandRunner;
  readonly createAdapter?: typeof createDockerExecutionAdapter;
  readonly investigate?: typeof runInvestigation;
  readonly writeArtifact?: (dir: string, fileName: string, body: string) => string;
  readonly log?: (line: string) => void;
  readonly logError?: (line: string) => void;
}

function defaultDockerRunner(): CommandRunner {
  return (argv, timeoutMs) =>
    runProcess([process.env.GATEKEEPER_DOCKER_BIN ?? "docker", ...argv], {
      timeoutMs,
      env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" }
    });
}

export function writeArtifactFile(dir: string, fileName: string, body: string): string {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, fileName);
  writeFileSync(target, body);
  return target;
}

/**
 * The whole verification as one injected call. Returns an exit code instead of exiting so every
 * failure branch is reachable from a test; the caller decides whether that ends the process.
 */
export async function runVerifyRepair(deps: VerifyRepairDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const argv = deps.argv ?? process.argv;
  const log = deps.log ?? ((line: string) => console.log(line));
  const logError = deps.logError ?? ((line: string) => console.error(line));
  const docker = deps.dockerRunner ?? defaultDockerRunner();
  const write = deps.writeArtifact ?? writeArtifactFile;

  try {
    const repairedSha = assertCommitSha(argv[2] ?? "");
    const repositoryPath = repairRepositoryPath(env);

    const availability = await probeDocker(docker);
    if (!availability.available) {
      throw new RepairVerificationError(`docker is unavailable: ${availability.reason ?? "unknown reason"}`);
    }

    // Resolved once, then used verbatim for all four containers.
    const resolved = await resolveImageDigest(docker, IMAGE_REFERENCE);
    const resolvedDigest = assertImmutableImageDigest(resolved.digest);
    log(`image ${IMAGE_REFERENCE} @ ${resolvedDigest}`);

    const request = buildInvestigationRequest(resolvedDigest, repairedSha);
    const created = await (deps.createAdapter ?? createDockerExecutionAdapter)({
      repositoryPath,
      imageReference: IMAGE_REFERENCE,
      dockerRunner: docker,
      gitRunner: defaultGitRunner,
      runtimeLabel: RUNTIME_LABEL,
      baseCommit: request.baseCommit,
      prCommit: request.prCommit,
      limits: DEFAULT_CONTAINER_LIMITS
    });

    try {
      assertCompleteEvidence(created.snapshots);
      const clock = systemClock;
      const investigationId = buildInvestigationId({
        repository: request.repository,
        baseSha: BASE_SHA,
        prSha: repairedSha,
        profileId: request.profile.profileId,
        createdAt: clock.at(0)
      });
      const { evidence, diagnosis } = await (deps.investigate ?? runInvestigation)(request, {
        adapter: created.adapter,
        clock,
        investigationId
      });

      const securityArgs = buildSecurityArgs(resolvedDigest, created.snapshots.base.root);

      const artifact = buildVerificationArtifact({
        investigationId,
        resolvedDigest,
        architecture: availability.architecture,
        repairedSha,
        profile: request.profile,
        securityArgs,
        snapshotFileCounts: { base: created.snapshots.base.fileCount, pr: created.snapshots.pr.fileCount },
        evidence: evidence as unknown as ArtifactInput["evidence"],
        diagnosis
      });

      const serialized = JSON.stringify(artifact, null, 2);
      const digest = artifactDigest(serialized);
      const target = write(OUT_DIR, verificationFileName(digest), serialized + "\n");

      for (const run of artifact.runs) {
        log(`  ${run.role} r${run.repetition}: exit=${run.exitCode} ${run.durationMs}ms outcome=${run.outcome} mode=${run.executionMode}`);
      }
      log(`  diagnosis: ${diagnosis.classification}`);
      log(`  artifact: ${target}`);
      log(`  artifact digest: ${digest}`);

      const summary = summarizeRuns(artifact.runs as unknown as RunSummaryInput[]);
      if (!summary.verified) {
        throw new RepairVerificationError(summarizeFailureMessage(summary));
      }
      log("VERIFIED: 2/2 base, 2/2 repaired candidate, one image identity, real containers");
      return 0;
    } finally {
      cleanupSnapshots(created.scratchRoot);
    }
  } catch (error) {
    // Expected operator and infrastructure outcomes both end the run with a reported reason; anything
    // else is a bug and keeps its stack.
    if (!(error instanceof RepairVerificationError) && !(error instanceof InfrastructureFailure)) throw error;
    logError(`[FAIL] ${error.message}`);
    return 1;
  }
}

if (isDirectExecution(import.meta.url)) {
  process.exit(await runVerifyRepair());
}
