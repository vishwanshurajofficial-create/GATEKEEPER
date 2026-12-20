#!/usr/bin/env node
/**
 * Mission 007B — verify the reviewed PR repair in hardened containers only.
 *
 * This is NOT the acceptance sequence: it builds no image, pins no new digest and writes no
 * Replay Capsule. It reuses the existing adapter against one already-installed image and records
 * the outcome to the gitignored `.gatekeeper/repair-verification/` directory.
 *
 *   npx tsx scripts/verify-repair.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256Hex } from "../src/canonical.js";
import { buildInvestigationId, runInvestigation } from "../src/orchestrator.js";
import { cleanupSnapshots, createDockerExecutionAdapter } from "../src/execution/docker/adapter.js";
import { defaultGitRunner, probeDocker, resolveImageDigest, type CommandRunner } from "../src/execution/docker/cli.js";
import { DEFAULT_CONTAINER_LIMITS, assertNoForbiddenFlags, buildDockerRunArgs } from "../src/execution/docker/args.js";
import { runProcess } from "../src/execution/docker/process.js";
import { systemClock, type InvestigationRequest } from "../src/domain.js";
import { FIXTURE_ARGV, IMAGE_REFERENCE, RUNTIME_LABEL } from "./docker-acceptance.js";

const REPOSITORY = "vishwanshurajofficial-create/gatekeeper-vitest-demo";
const BASE_SHA = "30f79e622a26b93f68d5baec93dffbebb2cdd389";
const REPAIRED_SHA = process.argv[2] ?? "";

const OUT_DIR = resolve(".gatekeeper/repair-verification");
const DOCKER: CommandRunner = (argv, timeoutMs) =>
  runProcess([process.env.GATEKEEPER_DOCKER_BIN ?? "docker", ...argv], {
    timeoutMs,
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" }
  });

function stop(message: string): never {
  console.error(`[FAIL] ${message}`);
  process.exit(1);
}

if (!/^[0-9a-f]{40}$/.test(REPAIRED_SHA)) {
  stop(`usage: verify-repair.ts <repaired-commit-sha> (got '${REPAIRED_SHA}')`);
}
if (!process.env.GATEKEEPER_REPAIR_REPO) {
  stop("set GATEKEEPER_REPAIR_REPO to the local clone holding both commits");
}
const repositoryPath = resolve(process.env.GATEKEEPER_REPAIR_REPO);

const availability = await probeDocker(DOCKER);
if (!availability.available) {
  stop(`docker is unavailable: ${availability.reason ?? "unknown reason"}`);
}
// Resolved once, then used verbatim for all four containers.
const resolved = await resolveImageDigest(DOCKER, IMAGE_REFERENCE);
if (!resolved.digest || !/^sha256:[0-9a-f]{64}$/.test(resolved.digest)) {
  stop(`${IMAGE_REFERENCE} does not resolve to an immutable digest`);
}
console.log(`image ${IMAGE_REFERENCE} @ ${resolved.digest}`);

const request: InvestigationRequest = {
  repository: REPOSITORY,
  title: "Local candidate verification of the discount repair",
  baseCommit: { repository: REPOSITORY, sha: BASE_SHA, ref: "refs/heads/main" },
  prCommit: { repository: REPOSITORY, sha: REPAIRED_SHA, ref: "local/candidate" },
  profile: {
    profileId: "vitest-basic",
    language: "typescript",
    testRunner: "vitest",
    argv: [...FIXTURE_ARGV],
    repetitions: 2,
    timeoutSeconds: 120,
    container: { reference: IMAGE_REFERENCE, digest: resolved.digest }
  }
};

const created = await createDockerExecutionAdapter({
  repositoryPath,
  imageReference: IMAGE_REFERENCE,
  dockerRunner: DOCKER,
  gitRunner: defaultGitRunner,
  runtimeLabel: RUNTIME_LABEL,
  baseCommit: request.baseCommit,
  prCommit: request.prCommit,
  limits: DEFAULT_CONTAINER_LIMITS
});

try {
  const clock = systemClock;
  const investigationId = buildInvestigationId({
    repository: request.repository,
    baseSha: BASE_SHA,
    prSha: REPAIRED_SHA,
    profileId: request.profile.profileId,
    createdAt: clock.at(0)
  });
  const { evidence, diagnosis } = await runInvestigation(request, { adapter: created.adapter, clock, investigationId });

  // The adapter builds its arguments with this exact function; replay it so the recorded
  // security surface is the one that ran, not a description of it.
  const securityArgs = buildDockerRunArgs({
    imageDigest: resolved.digest,
    snapshotDir: created.snapshots.base.root,
    containerName: "gatekeeper-repair-verification",
    argv: request.profile.argv,
    limits: DEFAULT_CONTAINER_LIMITS
  });
  assertNoForbiddenFlags(securityArgs);

  const artifact = {
    kind: "local-candidate-verification" as const,
    note: "Not a published GitHub PR repair. Both revisions were executed from local commits in one image, on this host.",
    generatedAt: new Date().toISOString(),
    investigationId,
    repository: REPOSITORY,
    image: { reference: IMAGE_REFERENCE, digest: resolved.digest, architecture: availability.architecture },
    revisions: {
      base: BASE_SHA,
      repairedCandidate: { sha: REPAIRED_SHA, identity: "local-only commit; remote PR branch unmodified" }
    },
    profile: request.profile,
    containers: {
      securityArgs,
      limits: DEFAULT_CONTAINER_LIMITS,
      snapshotFileCounts: { base: created.snapshots.base.fileCount, pr: created.snapshots.pr.fileCount }
    },
    runs: evidence.runs.map((run) => ({
      runId: run.runId,
      role: run.role,
      commitSha: run.commitSha,
      repetition: run.repetition,
      exitCode: run.exitCode,
      outcome: run.outcome,
      durationMs: run.durationMs,
      executionMode: run.executionMode,
      failureSignatures: run.failureSignatures
    })),
    environment: evidence.environment,
    diagnosis: {
      classification: diagnosis.classification,
      summary: diagnosis.summary,
      base: diagnosis.base,
      pr: diagnosis.pr
    }
  };

  const serialized = JSON.stringify(artifact, null, 2);
  const digest = `sha256:${sha256Hex(serialized)}`;
  mkdirSync(OUT_DIR, { recursive: true });
  const target = join(OUT_DIR, `verification-${digest.slice(7, 23)}.json`);
  writeFileSync(target, serialized + "\n");

  for (const run of artifact.runs) {
    console.log(`  ${run.role} r${run.repetition}: exit=${run.exitCode} ${run.durationMs}ms outcome=${run.outcome} mode=${run.executionMode}`);
  }
  console.log(`  diagnosis: ${diagnosis.classification}`);
  console.log(`  artifact: ${target}`);
  console.log(`  artifact digest: ${digest}`);

  const basePassed = artifact.runs.filter((r) => r.role === "base" && r.outcome === "passed").length;
  const prPassed = artifact.runs.filter((r) => r.role === "pr" && r.outcome === "passed").length;
  const allReal = artifact.runs.every((r) => r.executionMode === "real");
  const sameImage = new Set(artifact.runs.map((r) => r.commitSha)).size === 2;

  if (basePassed !== 2 || prPassed !== 2 || !allReal || !sameImage) {
    stop(`expected 2/2 base and 2/2 repaired; got base=${basePassed}/2 pr=${prPassed}/2 real=${allReal}`);
  }
  console.log("VERIFIED: 2/2 base, 2/2 repaired candidate, one image identity, real containers");
} finally {
  cleanupSnapshots(created.scratchRoot);
}
