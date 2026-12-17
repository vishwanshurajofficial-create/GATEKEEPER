// The real execution adapter: one hardened container per repetition, one immutable image digest.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutionEnvironment, RawFailure, RevisionRole, TestRunOutcome } from "../../domain.js";
import { sha256Hex } from "../../canonical.js";
import type { ExecutionAdapter, ExecutionRequest, ExecutionResult } from "../adapter.js";
import { InfrastructureFailure, buildDockerRunArgs, assertNoForbiddenFlags, DEFAULT_CONTAINER_LIMITS, type ContainerLimits } from "./args.js";
import { probeDocker, resolveImageDigest, type CommandRunner, type DockerAvailability } from "./cli.js";
import { parseVitestJson } from "./reporter.js";
import { prepareSnapshot, type PreparedSnapshot } from "./snapshot.js";

export interface DockerAdapterOptions {
  readonly imageReference: string;
  /** Declared digest. When omitted the adapter resolves the image and reports what it found. */
  readonly imageDigest?: string | null;
  readonly repositoryPath: string;
  readonly snapshots: Readonly<Record<RevisionRole, PreparedSnapshot>>;
  readonly runtimeLabel: string;
  readonly limits?: ContainerLimits;
  readonly dockerRunner: CommandRunner;
  readonly dockerAvailability: DockerAvailability;
  readonly now?: () => number;
}

const DOCKER_DAEMON_EXIT = 125;
const TIMEOUT_EXIT = 137;

export class DockerExecutionAdapter implements ExecutionAdapter {
  readonly adapterId: string;
  readonly executionMode = "real" as const;
  readonly digest: string;
  private readonly limits: ContainerLimits;
  private readonly now: () => number;

  constructor(private readonly options: DockerAdapterOptions) {
    this.digest = options.imageDigest ?? options.dockerAvailability.digest ?? "";
    if (!options.dockerAvailability.available) {
      throw new InfrastructureFailure(`docker is unavailable: ${options.dockerAvailability.reason ?? "unknown reason"}`);
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(this.digest)) {
      throw new InfrastructureFailure(
        `refusing to execute with a mutable image reference '${options.imageReference}': pin an immutable sha256 digest`
      );
    }
    this.limits = options.limits ?? DEFAULT_CONTAINER_LIMITS;
    this.adapterId = `docker:${options.imageReference}@${this.digest.slice(0, 19)}`;
    this.now = options.now ?? (() => Date.now());
  }

  async describeEnvironment(_request: ExecutionRequest): Promise<ExecutionEnvironment> {
    // The same image digest is used for both revisions; only the mounted snapshot differs.
    return {
      os: "linux",
      arch: this.options.dockerAvailability.architecture ?? "unknown",
      runtime: this.options.runtimeLabel,
      ciProvider: "docker",
      container: { reference: this.options.imageReference, digest: this.digest }
    };
  }

  async execute(request: ExecutionRequest): Promise<ExecutionResult> {
    const snapshot = this.options.snapshots[request.role];
    if (!snapshot) {
      throw new InfrastructureFailure(`no prepared snapshot for the ${request.role} revision`);
    }
    if (snapshot.commit.sha !== request.commit.sha) {
      throw new InfrastructureFailure(
        `snapshot identity mismatch: prepared ${snapshot.commit.sha} for role ${request.role} but asked to run ${request.commit.sha}`
      );
    }
    const containerName = `gatekeeper-${request.role}-r${request.repetition}-${sha256Hex(`${snapshot.commit.sha}:${request.repetition}`).slice(0, 8)}`;
    const runArgs = buildDockerRunArgs({
      imageDigest: this.digest,
      snapshotDir: snapshot.root,
      containerName,
      argv: request.profile.argv,
      limits: { ...this.limits, timeoutSeconds: request.profile.timeoutSeconds }
    });
    assertNoForbiddenFlags(runArgs);

    const startedAtMs = this.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const outcome = await this.options.dockerRunner(
      runArgs,
      // The process timeout is a hard backstop slightly past the container's own budget.
      (request.profile.timeoutSeconds + 15) * 1000
    );
    const finishedAt = new Date(this.now()).toISOString();
    const environment = await this.describeEnvironment(request);
    const log = join("stdout", outcome.stdout, "stderr", outcome.stderr).toString();
    const logParts = [
      `$ docker ${runArgs.filter((arg) => arg !== "--rm").join(" ")}`.replace(/--mount [^ ]+/g, "--mount <redacted-path>"),
      `exit=${outcome.exitCode ?? "null"} timedOut=${outcome.timedOut}`,
      outcome.stdoutTruncated ? "[stdout truncated at the output cap]" : "",
      "--- stdout ---",
      outcome.stdout,
      "--- stderr ---",
      outcome.stderr
    ].filter((part) => part !== "");

    // Infrastructure failures are never a test verdict: they become `error` evidence.
    if (outcome.timedOut) {
      return this.result(
        request,
        environment,
        startedAt,
        finishedAt,
        "incomplete",
        null,
        [],
        `${logParts.join("\n")}\n[TIMEOUT] the container exceeded ${request.profile.timeoutSeconds}s and was killed`
      );
    }
    if (outcome.exitCode === DOCKER_DAEMON_EXIT) {
      return this.result(
        request,
        environment,
        startedAt,
        finishedAt,
        "error",
        null,
        [],
        `${logParts.join("\n")}\n[DOCKER-ERROR] the docker daemon rejected the run`
      );
    }

    const parsed = parseVitestJson(outcome.stdout);
    const failures: readonly RawFailure[] = parsed.failures;
    let verdict: TestRunOutcome;
    if (outcome.exitCode === 0) {
      verdict = "passed";
    } else if (parsed.problem === null && failures.length > 0) {
      verdict = "failed";
    } else if (outcome.exitCode === TIMEOUT_EXIT) {
      verdict = "incomplete";
    } else if (parsed.problem !== null) {
      // A non-zero exit with no usable test report is missing evidence, not a regression.
      verdict = "incomplete";
    } else {
      verdict = "failed";
    }
    const reporterNote = parsed.problem === null ? "" : `\n[REPORTER] ${parsed.problem}`;
    return this.result(
      request,
      environment,
      startedAt,
      finishedAt,
      verdict,
      outcome.exitCode,
      failures,
      `${logParts.join("\n")}${reporterNote}`
    );
  }

  private result(
    request: ExecutionRequest,
    environment: ExecutionEnvironment,
    startedAt: string,
    finishedAt: string,
    outcome: TestRunOutcome,
    exitCode: number | null,
    failures: readonly RawFailure[],
    rawLog: string
  ): ExecutionResult {
    return {
      executionMode: "real",
      environment,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
      exitCode,
      outcome,
      rawFailures: failures,
      rawLog
    };
  }
}

export interface CreateDockerAdapterOptions {
  readonly repositoryPath: string;
  readonly imageReference: string;
  readonly dockerRunner: CommandRunner;
  readonly gitRunner: CommandRunner;
  readonly runtimeLabel: string;
  readonly baseCommit: { readonly sha: string; readonly repository: string; readonly ref: string };
  readonly prCommit: { readonly sha: string; readonly repository: string; readonly ref: string };
  readonly limits?: ContainerLimits;
}

export interface CreatedDockerAdapter {
  readonly adapter: DockerExecutionAdapter;
  readonly digest: string;
  readonly snapshots: Readonly<Record<RevisionRole, PreparedSnapshot>>;
  readonly scratchRoot: string;
}

/** Probes the daemon, resolves the immutable digest, then snapshots both revisions without executing them. */
export async function createDockerExecutionAdapter(
  options: CreateDockerAdapterOptions
): Promise<CreatedDockerAdapter> {
  const availability = await probeDocker(options.dockerRunner);
  if (!availability.available) {
    throw new InfrastructureFailure(`docker is unavailable: ${availability.reason ?? "unknown reason"}`);
  }
  const resolved = await resolveImageDigest(options.dockerRunner, options.imageReference);
  const scratchRoot = mkdtempSync(join(tmpdir(), "gatekeeper-docker-"));
  mkdirSync(scratchRoot, { recursive: true });
  try {
    const base = await prepareSnapshot({
      role: "base",
      repositoryPath: options.repositoryPath,
      commit: options.baseCommit,
      destinationRoot: scratchRoot,
      gitRunner: options.gitRunner
    });
    const pr = await prepareSnapshot({
      role: "pr",
      repositoryPath: options.repositoryPath,
      commit: options.prCommit,
      destinationRoot: scratchRoot,
      gitRunner: options.gitRunner
    });
    const adapter = new DockerExecutionAdapter({
      imageReference: options.imageReference,
      imageDigest: resolved.digest,
      repositoryPath: options.repositoryPath,
      snapshots: { base, pr },
      runtimeLabel: options.runtimeLabel,
      dockerRunner: options.dockerRunner,
      dockerAvailability: { ...availability, digest: resolved.digest },
      limits: options.limits
    });
    return { adapter, digest: resolved.digest, snapshots: { base, pr }, scratchRoot };
  } catch (error) {
    rmSync(scratchRoot, { recursive: true, force: true });
    throw error;
  }
}

export function cleanupSnapshots(scratchRoot: string): void {
  rmSync(scratchRoot, { recursive: true, force: true });
}

/** Re-exported so callers can build a scratch directory in tests. */
export function createScratchRoot(): string {
  return mkdtempSync(join(tmpdir(), "gatekeeper-docker-"));
}
