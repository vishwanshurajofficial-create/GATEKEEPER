// Container invocation policy. Pure argument construction, so the security flags are unit-testable.

/** Raised when Docker itself failed. Never a test result, never a regression. */
export class InfrastructureFailure extends Error {
  readonly detail: string;

  constructor(message: string, detail = "") {
    super(message);
    this.name = "InfrastructureFailure";
    this.detail = detail;
  }
}

export interface ContainerLimits {
  readonly memoryMb: number;
  readonly cpus: number;
  readonly pidsLimit: number;
  readonly timeoutSeconds: number;
  readonly tmpfsSizeMb: number;
}

/**
 * Conservative budget for a 16 GB Apple Silicon host: each container is capped well below the
 * machine so a runaway suite cannot starve the developer's machine.
 */
export const DEFAULT_CONTAINER_LIMITS: ContainerLimits = {
  memoryMb: 2048,
  cpus: 2,
  pidsLimit: 256,
  timeoutSeconds: 120,
  tmpfsSizeMb: 256
};

export function assertContainerLimits(limits: ContainerLimits): ContainerLimits {
  const issues: string[] = [];
  const positiveInt = (name: string, value: number, max: number): void => {
    if (!Number.isInteger(value) || value < 1 || value > max) {
      issues.push(`${name} must be an integer between 1 and ${max}`);
    }
  };
  positiveInt("memoryMb", limits.memoryMb, 8192);
  positiveInt("pidsLimit", limits.pidsLimit, 4096);
  positiveInt("timeoutSeconds", limits.timeoutSeconds, 3600);
  positiveInt("tmpfsSizeMb", limits.tmpfsSizeMb, 2048);
  if (!Number.isFinite(limits.cpus) || limits.cpus <= 0 || limits.cpus > 8) {
    issues.push("cpus must be greater than 0 and at most 8");
  }
  if (issues.length > 0) {
    throw new InfrastructureFailure(`invalid container limits: ${issues.join("; ")}`);
  }
  return limits;
}

export interface DockerRunOptions {
  readonly imageDigest: string;
  readonly snapshotDir: string;
  readonly containerName: string;
  readonly argv: readonly string[];
  readonly limits: ContainerLimits;
}

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const CONTAINER_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;

/**
 * Builds `docker run` arguments as an array. No shell is involved anywhere, so neither the image
 * reference nor the test argv can be re-interpreted as shell syntax.
 */
export function buildDockerRunArgs(options: DockerRunOptions): string[] {
  const { imageDigest, snapshotDir, containerName, argv, limits } = options;
  if (!DIGEST_PATTERN.test(imageDigest)) {
    throw new InfrastructureFailure(
      `refusing to execute a mutable image reference '${imageDigest}': an immutable sha256 digest is required`
    );
  }
  if (!CONTAINER_NAME_PATTERN.test(containerName)) {
    throw new InfrastructureFailure(`invalid container name '${containerName}'`);
  }
  if (!snapshotDir.startsWith("/")) {
    throw new InfrastructureFailure(`snapshotDir must be an absolute path, got '${snapshotDir}'`);
  }
  // Docker's --mount parser splits on commas, so a path containing one is unrepresentable and ambiguous.
  if (snapshotDir.includes(",")) {
    throw new InfrastructureFailure(`snapshotDir must not contain a comma: '${snapshotDir}'`);
  }
  if (argv.length === 0) {
    throw new InfrastructureFailure("the test command argv is empty");
  }
  assertContainerLimits(limits);

  return [
    "run",
    "--rm",
    "--name",
    containerName,
    // No host network, so no exfiltration and no surprise downloads.
    "--network",
    "none",
    // No elevated or additional capabilities, and no way to gain them.
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    // Immutable root filesystem; the only writable paths are the tmpfs below.
    "--read-only",
    // Never root inside the container.
    "--user",
    "1000:1000",
    "--memory",
    `${limits.memoryMb}m`,
    "--memory-swap",
    `${limits.memoryMb}m`,
    "--cpus",
    String(limits.cpus),
    "--pids-limit",
    String(limits.pidsLimit),
    "--workdir",
    "/work",
    "--tmpfs",
    // `exec` is required: the harness copies the test runner into this tmpfs and runs it there.
    // Docker's tmpfs defaults to noexec, which would make every runner binary unlaunchable (EACCES).
    `/tmp:rw,nosuid,nodev,exec,size=${limits.tmpfsSizeMb}m`,
    // Read-only source snapshot: repository code cannot rewrite its own inputs or the host.
    "--mount",
    `type=bind,source=${snapshotDir},target=/work,readonly`,
    "--env",
    "HOME=/tmp",
    "--env",
    "CI=true",
    imageDigest,
    ...argv
  ];
}

/** Flags that must never appear in a generated invocation. Asserted by unit tests. */
export const FORBIDDEN_RUN_FLAGS: readonly string[] = [
  "--privileged",
  "--network=host",
  "--net=host",
  "--pid=host",
  "--ipc=host",
  "--uts=host",
  "--cap-add",
  "--userns=host",
  "-v",
  "--volume",
  "--device"
];

export function assertNoForbiddenFlags(args: readonly string[]): void {
  for (const arg of args) {
    const normalized = arg.startsWith("--mount") ? arg : arg.split("=")[0] ?? arg;
    if (FORBIDDEN_RUN_FLAGS.includes(normalized) || FORBIDDEN_RUN_FLAGS.includes(arg)) {
      throw new InfrastructureFailure(`refusing to run with forbidden docker flag '${arg}'`);
    }
    if (arg.includes("docker.sock")) {
      throw new InfrastructureFailure("refusing to expose the docker socket to a container");
    }
  }
}
