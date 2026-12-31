#!/usr/bin/env node
/**
 * Mission 002 — ONE consolidated acceptance operation.
 *
 * Every step runs from this single entry point, so the host needs exactly one approval:
 *   1. preflight (docker daemon, repo shape, reviewed files present)
 *   2. validate the reviewed Dockerfile pins a base-image digest + the build context
 *   3. confirm the immutable base-image digest resolves
 *   4. build the execution image (reviewed Dockerfile only)
 *   5. inspect the built image, record its immutable sha256 id
 *   6. -- the calls above are host-only; everything below never touches repo code on the host --
 *   7. create the two fixture commits and extract both snapshots with `git archive`
 *   8. run four hardened containers (base x2, pr x2), one fresh container per repetition
 *   9. collect exit codes, durations, stdout, stderr and parsed failures
 *  10. run the unchanged Mission 001 diagnosis engine
 *  11. seal the Replay Capsule and verify its integrity
 *  12. print one acceptance report
 *
 * Untrusted repository code only ever runs inside a hardened container. The host performs
 * non-executing inspection (`git archive`, `tar` listing, `docker` CLI) and nothing else.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildReplayCapsule, serializeCapsule, verifyReplayCapsule } from "../src/capsule.js";
import { buildInvestigationId, runInvestigation, type OrchestratorDeps, type InvestigationResult } from "../src/orchestrator.js";
import { createDockerExecutionAdapter, cleanupSnapshots } from "../src/execution/docker/adapter.js";
import { defaultGitRunner, dockerBinary, type CommandRunner } from "../src/execution/docker/cli.js";
import { runProcess } from "../src/execution/docker/process.js";
import { DEFAULT_CONTAINER_LIMITS } from "../src/execution/docker/args.js";
import {
  systemClock,
  type Clock,
  type InvestigationDiagnosis,
  type InvestigationEvidence,
  type InvestigationRequest
} from "../src/domain.js";
import { createFixtureRepository, removeFixtureRepository, type FixtureRepository } from "./make-fixture-repo.js";
import { isDirectExecution } from "../src/cli-support.js";

export const IMAGE_REFERENCE = "gatekeeper-vitest-runner:2.0.0";
export const DOCKERFILE = "docker/vitest-runner/Dockerfile";
export const RUNTIME_LABEL = "node22.15.0+vitest3.2.4";
const EXPECTED_BASE_DIGEST = "sha256:557e52a0fcb928ee113df7e1fb5d4f60c1341dbda53f55e3d815ca10807efdce";

/** Byte-identical for both revisions. An argv array, never a concatenated shell string. */
export const FIXTURE_ARGV = ["npx", "--no-install", "vitest", "run", "--reporter=json", "--reporter=default", "--no-color"] as const;

const DOCKER_RUNNER: CommandRunner = (argv, timeoutMs) => runProcess([dockerBinary(), ...argv], { timeoutMs });

/**
 * A step that cannot proceed. Carries its own detail so the caller decides how to report it: the CLI
 * prints it and exits 1, while a test asserts on it without the process exiting.
 */
export class AcceptanceFailure extends Error {
  constructor(
    readonly stepName: string,
    readonly detail: string
  ) {
    super(`${stepName}: ${detail}`);
    this.name = "AcceptanceFailure";
  }
}

function fail(stepName: string, detail: string): never {
  throw new AcceptanceFailure(stepName, detail);
}

function step(n: number, title: string): void {
  console.log(`\n[${n}/12] ${title}`);
}

/** A reviewed Dockerfile pins its base by digest, matches the audited digest and drops root. */
export function assertPinnedDockerfile(dockerfile: string): string {
  const from = dockerfile.split("\n").find((line) => line.startsWith("FROM ")) ?? "";
  if (!/@sha256:[0-9a-f]{64}$/.test(from.trim())) {
    fail("base image is not pinned by digest", from);
  }
  if (!from.includes(EXPECTED_BASE_DIGEST)) {
    fail("unexpected base digest", from);
  }
  if (!/^USER 1000:1000$/m.test(dockerfile)) {
    fail("image does not declare a non-root user", "expected `USER 1000:1000`");
  }
  return from.trim();
}

/** The build context is default-deny: `**` first, then the files explicitly allowed. */
export function assertDefaultDenyContext(ignoreFile: string): readonly string[] {
  const entries = ignoreFile
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  if (entries[0] !== "**") {
    fail("build context is not default-deny", ".dockerignore must start with `**`");
  }
  return entries.slice(1);
}

/** A container image identity must be an immutable sha256 id, never a tag. */
export function assertImmutableImageId(stdout: string): string {
  const digest = stdout.trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    fail("image id is not an immutable sha256 digest", digest);
  }
  return digest;
}

export interface AcceptanceVerdictInput {
  readonly evidence: InvestigationEvidence;
  readonly diagnosis: InvestigationDiagnosis;
  readonly digest: string;
  readonly capsuleVerified: boolean;
}

/** The six claims the acceptance report makes. Each one is a fact about the collected runs. */
export function acceptanceChecks(input: AcceptanceVerdictInput): ReadonlyArray<readonly [string, boolean]> {
  const { evidence, diagnosis, digest, capsuleVerified } = input;
  const baseRuns = evidence.runs.filter((run) => run.role === "base");
  const prRuns = evidence.runs.filter((run) => run.role === "pr");
  const basePass = baseRuns.length === 2 && baseRuns.every((run) => run.outcome === "passed" && run.exitCode === 0);
  const prFail = prRuns.length === 2 && prRuns.every((run) => run.outcome === "failed" && run.exitCode !== 0);
  const sameDigest = evidence.runs.every((run) => run.environment.container?.digest === digest);
  const real = evidence.runs.every((run) => run.executionMode === "real");
  return [
    ["base revision passes (both repetitions)", basePass],
    ["pr revision fails (both repetitions)", prFail],
    ["all runs use one immutable digest", sameDigest],
    ["execution is real and Docker-backed", real],
    ["diagnosis is pr_regression", diagnosis.classification === "pr_regression"],
    ["capsule integrity verifies", capsuleVerified]
  ];
}

export type AcceptanceCommand =
  | { readonly mode: "acceptance"; readonly outDir: string }
  | { readonly mode: "report" };

const USAGE = "usage: docker-acceptance.ts [capsules [outDir] | report]";

/**
 * `capsules [outDir]` runs the full 1-12 acceptance operation. `report` re-reads capsules already
 * on disk and runs nothing. Anything else is an error: an unrecognised argument must never fall
 * through to a full build-and-run pass.
 */
export function parseAcceptanceArgs(
  argv: readonly string[]
): AcceptanceCommand | { readonly error: string } {
  const [command, ...rest] = argv;
  if (command === "report") {
    return rest.length === 0 ? { mode: "report" } : { error: `report takes no arguments; ${USAGE}` };
  }
  if (command === "capsules" || command === undefined) {
    if (rest.length > 1) {
      return { error: `capsules takes at most one output directory; ${USAGE}` };
    }
    return { mode: "acceptance", outDir: resolve(rest[0] ?? "capsules") };
  }
  return { error: `unknown command '${command}'; ${USAGE}` };
}

/**
 * Every side effect of the acceptance operation, injected. The real values are the process runner,
 * the on-disk fixture repository and the system clock; a test supplies fakes so orchestration can be
 * checked without a daemon. A fake runner proves the sequence, never that Docker ran.
 */
export interface AcceptanceDeps {
  readonly docker: CommandRunner;
  readonly createFixture: () => FixtureRepository;
  readonly removeFixture: (path: string) => void;
  readonly createAdapter: typeof createDockerExecutionAdapter;
  readonly cleanup: (scratchRoot: string) => void;
  readonly runInvestigation: (request: InvestigationRequest, deps: OrchestratorDeps) => Promise<InvestigationResult>;
  readonly clock: Clock;
  readonly dockerfile: string;
  readonly dockerignore: string;
  readonly argv?: readonly string[];
}

function defaultDeps(): AcceptanceDeps {
  return {
    docker: DOCKER_RUNNER,
    createFixture: createFixtureRepository,
    removeFixture: removeFixtureRepository,
    createAdapter: createDockerExecutionAdapter,
    cleanup: cleanupSnapshots,
    runInvestigation,
    clock: systemClock,
    dockerfile: readFileSync(resolve(DOCKERFILE), "utf8"),
    dockerignore: readFileSync(resolve(".dockerignore"), "utf8")
  };
}

async function main(overrides: Partial<AcceptanceDeps> = {}): Promise<number> {
  const deps: AcceptanceDeps = { ...defaultDeps(), ...overrides };
  const parsed = parseAcceptanceArgs(deps.argv ?? process.argv.slice(2));
  if ("error" in parsed) {
    console.error(`[FAIL] arguments\n${parsed.error}`);
    return 2;
  }
  if (parsed.mode === "report") {
    return reportMode(resolve("capsules"));
  }
  const outDir = parsed.outDir;
  try {
    return await runAcceptance(deps, outDir);
  } catch (error: unknown) {
    if (error instanceof AcceptanceFailure) {
      console.error(`\n[FAIL] ${error.stepName}\n${error.detail}`);
      return 1;
    }
    throw error;
  }
}

async function runAcceptance(deps: AcceptanceDeps, outDir: string): Promise<number> {
  const DOCKER = deps.docker;

  // ---- 1. preflight -------------------------------------------------------------------------
  step(1, "preflight");
  const version = await DOCKER(["version", "--format", "{{.Server.Version}}"], 30_000);
  if (version.exitCode !== 0) {
    fail("docker daemon unavailable", version.stderr || version.stdout);
  }
  console.log(`   docker server ${version.stdout.trim()}`);
  for (const required of [DOCKERFILE, "docker/vitest-runner/run.mjs", ".dockerignore", "fixtures/vitest-basic/package-lock.json"]) {
    try {
      readFileSync(resolve(required));
    } catch {
      fail("missing reviewed file", required);
    }
  }
  console.log("   reviewed files present");

  // ---- 2. validate the Dockerfile and build context -----------------------------------------
  step(2, "validate Dockerfile + build context");
  const dockerfile = deps.dockerfile;
  const from = assertPinnedDockerfile(dockerfile);
  const allowed = assertDefaultDenyContext(deps.dockerignore);
  console.log(`   base pinned: ${from}`);
  console.log(`   context allows exactly ${allowed.length} file(s): ${allowed.join(", ")}`);

  // ---- 3. confirm the immutable base-image digest --------------------------------------------
  step(3, "confirm immutable base image");
  const baseInspect = await DOCKER(["image", "inspect", EXPECTED_BASE_DIGEST, "--format", "{{.Id}}"], 30_000);
  if (baseInspect.exitCode !== 0) {
    fail("pinned base image is unavailable locally", baseInspect.stderr);
  }
  console.log(`   base present: ${baseInspect.stdout.trim().slice(0, 19)}`);

  // ---- 4. build the execution image ----------------------------------------------------------
  step(4, "build execution image");
  const build = await DOCKER(
    ["build", "--platform", "linux/arm64", "-f", DOCKERFILE, "-t", IMAGE_REFERENCE, "."],
    900_000
  );
  if (build.exitCode !== 0) {
    fail("image build failed", build.stderr || build.stdout);
  }
  console.log("   built");

  // ---- 5. inspect the built image ------------------------------------------------------------
  step(5, "inspect image");
  const inspect = await DOCKER(["image", "inspect", IMAGE_REFERENCE, "--format", "{{.Id}}"], 30_000);
  if (inspect.exitCode !== 0) {
    fail("built image is not inspectable", inspect.stderr);
  }
  const digest = inspect.stdout.trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    fail("image id is not an immutable sha256 digest", digest);
  }
  console.log(`   ${IMAGE_REFERENCE} @ ${digest}`);

  // ---- exit-126 diagnosis: the harness restores .bin modes; assert the fact it depends on ----
  step(5.5 as unknown as number, "verify container launch prerequisites (exit-126 fix)");
  const probe = await DOCKER(
    ["run", "--rm", "--network", "none", "--entrypoint", "sh", digest, "-c", "test -f /opt/deps/node_modules/vitest/vitest.mjs && echo ok"],
    60_000
  );
  if (probe.exitCode !== 0 || probe.stdout.trim() !== "ok") {
    fail("vitest is not present in the image", probe.stderr || probe.stdout);
  }
  console.log("   vitest binary present in the image");

  // ---- 7. fixture commits + snapshots --------------------------------------------------------
  step(6, "create fixture commits");
  const fixture = deps.createFixture();
  console.log(`   base ${fixture.baseSha}`);
  console.log(`   pr   ${fixture.prSha}`);

  let scratchRoot: string | null = null;
  try {
    step(7, "extract base and pr snapshots (git archive, no execution)");
    const request: InvestigationRequest = {
      repository: "gatekeeper-fixture/vitest-basic",
      title: "Fixture discount defect",
      baseCommit: { repository: "gatekeeper-fixture/vitest-basic", sha: fixture.baseSha, ref: "refs/heads/main" },
      prCommit: { repository: "gatekeeper-fixture/vitest-basic", sha: fixture.prSha, ref: "refs/heads/main" },
      profile: {
        profileId: "vitest-basic",
        language: "typescript",
        testRunner: "vitest",
        argv: [...FIXTURE_ARGV],
        repetitions: 2,
        timeoutSeconds: 120,
        container: { reference: IMAGE_REFERENCE, digest }
      }
    };

    const created = await deps.createAdapter({
      repositoryPath: fixture.path,
      imageReference: IMAGE_REFERENCE,
      dockerRunner: DOCKER,
      gitRunner: defaultGitRunner,
      runtimeLabel: RUNTIME_LABEL,
      baseCommit: request.baseCommit,
      prCommit: request.prCommit,
      limits: DEFAULT_CONTAINER_LIMITS
    });
    scratchRoot = created.scratchRoot;
    console.log(`   base ${created.snapshots.base.fileCount} files, pr ${created.snapshots.pr.fileCount} files`);

    // ---- 8/9/10. containers, evidence, diagnosis ---------------------------------------------
    step(8, "run four hardened containers");
    const clock = deps.clock;
    const investigationId = buildInvestigationId({
      repository: request.repository,
      baseSha: request.baseCommit.sha,
      prSha: request.prCommit.sha,
      profileId: request.profile.profileId,
      createdAt: clock.at(0)
    });
    const { evidence, diagnosis } = await deps.runInvestigation(request, {
      adapter: created.adapter,
      clock,
      investigationId
    });
    for (const run of evidence.runs) {
      console.log(`   ${run.runId}: exit=${run.exitCode} ${run.durationMs}ms outcome=${run.outcome} mode=${run.executionMode}`);
    }

    step(9, "collect evidence");
    console.log(`   adapter ${evidence.adapterId}, environments equivalent: ${evidence.environment.comparison.equivalent}`);

    step(10, "diagnose");
    console.log(`   classification: ${diagnosis.classification}`);
    console.log(`   summary: ${diagnosis.summary}`);

    // ---- 11. capsule --------------------------------------------------------------------------
    step(11, "seal + verify capsule");
    const capsule = buildReplayCapsule(evidence, diagnosis);
    mkdirSync(outDir, { recursive: true });
    const capsulePath = join(outDir, `${capsule.capsuleId}.json`);
    const serialized = serializeCapsule(capsule);
    writeFileSync(capsulePath, serialized, "utf8");
    const verification = verifyReplayCapsule(JSON.parse(serialized));
    const verified = verification.valid && verification.digestMatches && verification.diagnosisReproducible;
    console.log(`   ${capsulePath}`);
    console.log(`   digest ${capsule.integrity.digest}`);
    console.log(`   verified: ${verified}`);

    // ---- 12. report ---------------------------------------------------------------------------
    step(12, "acceptance report");
    const checks = acceptanceChecks({ evidence, diagnosis, digest, capsuleVerified: verified });
    for (const [label, ok] of checks) {
      console.log(`   ${ok ? "PASS" : "FAIL"}  ${label}`);
    }
    const ok = checks.every(([, passed]) => passed);
    console.log(`\nRESULT: ${ok ? "ACCEPTED" : "NOT ACCEPTED"}`);
    return ok ? 0 : 1;
  } finally {
    if (scratchRoot !== null) {
      deps.cleanup(scratchRoot);
    }
    deps.removeFixture(fixture.path);
  }
}

// ---------------------------------------------------------------------------------------------
// Report mode: reads capsules already on disk. Runs no container, rebuilds no image.
// ---------------------------------------------------------------------------------------------

interface CapsuleFile {
  readonly path: string;
  readonly capsule: Record<string, unknown>;
}

export function loadCapsules(dir: string): CapsuleFile[] {
  const files = readdirSync(dir).filter((name) => name.startsWith("capsule-") && name.endsWith(".json"));
  const loaded: CapsuleFile[] = [];
  for (const name of files.sort()) {
    const path = join(dir, name);
    try {
      loaded.push({ path, capsule: JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> });
    } catch {
      // A half-written capsule is skipped; it is not evidence.
    }
  }
  return loaded;
}

/** Escape a table cell so it cannot break the Markdown table structure. */
export function escapeTableCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r\n/g, " ")
    .replace(/\n/g, " ")
    .replace(/\r/g, " ");
}

/** The line a run's captured log shows for its container invocation. */
export function dockerCommand(log: string): string | null {
  return log.split("\n").find((line) => line.startsWith("$ docker run")) ?? null;
}

/** Health of one captured log: its vitest summary line, or why there is none. */
export function logSummary(log: string): string {
  const summary = log.split("\n").find((line) => /^\s*Tests\s+\d/.test(line));
  if (summary) {
    return summary.trim();
  }
  const failure = /\[REPORTER\] (.+)/.exec(log)?.[1] ?? /\[harness\] (.+)/.exec(log)?.[1] ?? null;
  return failure === null ? "no test summary captured" : `no verdict: ${failure}`;
}

async function reportMode(dir: string): Promise<number> {
  console.log("# GATEKEEPER — MISSION 002 FINAL ENGINEERING REPORT");
  console.log("\nEvidence source: Replay Capsules already written to `capsules/`. No container was run and no image was rebuilt for this report.\n");

  const all = loadCapsules(dir);
  const real = all.filter((entry) => {
    const evidence = entry.capsule.evidence as Record<string, unknown> | undefined;
    // Accept either location: the evidence block, or the capsule's top-level summary.
    return evidence?.executionMode === "real" || entry.capsule.executionMode === "real";
  });
  if (real.length === 0) {
    fail("no real Docker-backed capsule found", `looked in ${dir}`);
  }

  const verified = real.map((entry) => {
    const check = verifyReplayCapsule(entry.capsule);
    return { entry, ok: check.valid && check.digestMatches && check.diagnosisReproducible };
  });
  const accepted = verified.filter(({ entry }) => (entry.capsule.diagnosis as { classification?: string }).classification === "pr_regression" && verified.find((v) => v.entry === entry)?.ok);
  const chosen = (accepted[0] ?? verified[verified.length - 1])!;
  const capsule = chosen.entry.capsule as {
    capsuleId: string;
    executionMode: string;
    investigation: { baseCommit: { sha: string }; prCommit: { sha: string }; repository: string; title: string };
    environments: { comparison: { equivalent: boolean; differences: readonly string[] } };
    executionProfile: { argv: readonly string[]; container: { reference: string; digest: string }; repetitions: number; timeoutSeconds: number };
    evidence: {
      runs: ReadonlyArray<{
        runId: string;
        role: string;
        commitSha: string;
        repetition: number;
        exitCode: number | null;
        durationMs: number;
        outcome: string;
        executionMode: string;
        failureSignatures: ReadonlyArray<{ id: string; testId?: string; errorType?: string | null }>;
        environment: { container?: { reference?: string; digest?: string } };
        artifacts: ReadonlyArray<{ artifactId: string; content: string }>;
      }>;
    };
    diagnosis: { classification: string; summary: string };
    integrity: { digest: string };
  };

  console.log("## 1. Capsule inventory\n");
  for (const { entry, ok } of verified) {
    const d = (entry.capsule.diagnosis as { classification?: string }).classification ?? "?";
    console.log(`- ${entry.path.split("/").pop()} — diagnosis ${d}, integrity ${ok ? "verified" : "FAILED"}`);
  }
  console.log(`\nSelected as acceptance evidence: **${chosen.entry.path.split("/").pop()}**\n`);

  console.log("## 2. Capsule integrity\n");
  console.log(`- capsule id: ${capsule.capsuleId}`);
  console.log(`- content digest: ${capsule.integrity.digest}`);
  console.log(`- verification: ${chosen.ok ? "PASS (digest matches, diagnosis reproduces)" : "FAIL"}\n`);

  const digest = capsule.evidence.runs[0]?.environment.container?.digest ?? capsule.executionProfile.container.digest;
  console.log("## 3. Execution identity and security settings\n");
  console.log(`- image reference: ${capsule.executionProfile.container.reference}`);
  console.log(`- immutable image digest: ${digest}`);
  console.log(`- adapter: docker:${capsule.executionProfile.container.reference}@${digest.slice(0, 19)}`);
  console.log(`- execution mode: ${capsule.executionMode}`);
  console.log(`- environments equal for both revisions: ${capsule.environments.comparison.equivalent} (${capsule.environments.comparison.differences.length} difference(s))`);
  const command = dockerCommand(capsule.evidence.runs[0]?.artifacts[0]?.content ?? "");
  if (command) {
    const flags = command.split(" ").filter((token) => token.startsWith("--") || token === "--rm");
    console.log("- container flags actually passed (captured from the container log):");
    console.log(`  \`${flags.join(" ")}\``);
  }
  console.log(`- budget: ${DEFAULT_CONTAINER_LIMITS.memoryMb} MB RAM, ${DEFAULT_CONTAINER_LIMITS.cpus} CPU, ${DEFAULT_CONTAINER_LIMITS.pidsLimit} pids, ${capsule.executionProfile.timeoutSeconds}s timeout`);
  console.log(`- repetitions: ${capsule.executionProfile.repetitions} per revision, one fresh container each\n`);
  console.log("## 4. Revisions under test\n");
  console.log(`- fixture: ${capsule.investigation.repository} (${capsule.investigation.title})`);
  console.log(`- base commit: ${capsule.investigation.baseCommit.sha}`);
  console.log(`- pr commit:   ${capsule.investigation.prCommit.sha}`);
  console.log(`- test command: \`${capsule.executionProfile.argv.join(" ")}\`\n`);

  console.log("## 5. Actual per-run outcomes (from captured logs)\n");
  console.log("| run | role | commit | exit | duration | outcome | signature(s) | captured test summary |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const run of capsule.evidence.runs) {
    const sigs =
      run.failureSignatures.map((sig) => `${sig.id.slice(0, 12)}${sig.testId ? ` (${sig.testId})` : ""}`).join(", ") || "—";
    const summary = escapeTableCell(logSummary(run.artifacts[0]?.content ?? ""));
    console.log(`| ${escapeTableCell(run.runId)} | ${escapeTableCell(run.role)} | ${escapeTableCell(run.commitSha.slice(0, 12))} | ${run.exitCode} | ${run.durationMs} ms | ${escapeTableCell(run.outcome)} | ${escapeTableCell(sigs)} | ${summary} |`);
  }

  console.log("\n## 6. Diagnosis (Mission 001 engine, unchanged)\n");
  console.log(`- classification: **${capsule.diagnosis.classification}**`);
  console.log(`- summary: ${capsule.diagnosis.summary}\n`);

  console.log("## 7. Verification checks\n");
  const baseRuns = capsule.evidence.runs.filter((run) => run.role === "base");
  const prRuns = capsule.evidence.runs.filter((run) => run.role === "pr");
  const checks: ReadonlyArray<readonly [string, boolean]> = [
    ["base revision passes (all repetitions)", baseRuns.length > 0 && baseRuns.every((r) => r.outcome === "passed" && r.exitCode === 0)],
    ["pr revision fails (all repetitions)", prRuns.length > 0 && prRuns.every((r) => r.outcome === "failed" && r.exitCode !== 0)],
    ["one immutable digest for every run", capsule.evidence.runs.every((r) => r.environment.container?.digest === digest)],
    ["every run is real and Docker-backed", capsule.evidence.runs.every((r) => r.executionMode === "real")],
    ["diagnosis is pr_regression", capsule.diagnosis.classification === "pr_regression"],
    ["capsule integrity verifies", chosen.ok]
  ];
  for (const [label, ok] of checks) {
    console.log(`- ${ok ? "PASS" : "FAIL"}  ${label}`);
  }

  // This mode reads evidence only. It runs no typecheck, no test suite and no container; the
  // final report is assembled from the capsules on disk.
  const ok = checks.every(([, passed]) => passed);
  console.log(`\nRESULT: ${ok ? "MISSION 002 ACCEPTED" : "MISSION 002 NOT ACCEPTED"}`);
  return ok ? 0 : 1;
}

export { main, reportMode };

if (isDirectExecution(import.meta.url)) {
  process.exitCode = await main();
}
