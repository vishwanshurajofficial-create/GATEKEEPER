// Thin, injectable Docker CLI surface. Tests substitute a fake; production uses the real binaries.
import { InfrastructureFailure } from "./args.js";
import { runProcess, type ProcessOutcome } from "./process.js";

export interface CommandRunner {
  (argv: readonly string[], timeoutMs: number): Promise<ProcessOutcome>;
}

export const dockerBinary = process.env.GATEKEEPER_DOCKER_BIN ?? "docker";
export const gitBinary = process.env.GATEKEEPER_GIT_BIN ?? "git";

/** Docker CLI only: no host environment is forwarded beyond PATH. */
export function defaultDockerRunner(argv: readonly string[], timeoutMs: number): Promise<ProcessOutcome> {
  return runProcess([dockerBinary, ...argv], {
    timeoutMs,
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" }
  });
}

export function defaultGitRunner(argv: readonly string[], timeoutMs: number): Promise<ProcessOutcome> {
  return runProcess([gitBinary, ...argv], {
    timeoutMs,
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" }
  });
}

export async function requireSuccess(
  runner: CommandRunner,
  argv: readonly string[],
  timeoutMs: number,
  what: string
): Promise<string> {
  const outcome = await runner(argv, timeoutMs);
  if (outcome.timedOut) {
    throw new InfrastructureFailure(`${what} timed out after ${timeoutMs}ms`, outcome.stderr);
  }
  if (outcome.exitCode !== 0) {
    throw new InfrastructureFailure(
      `${what} failed with exit code ${outcome.exitCode}`,
      (outcome.stderr || outcome.stdout).trim().slice(0, 2000)
    );
  }
  return outcome.stdout.trim();
}

export interface DockerAvailability {
  readonly available: boolean;
  readonly serverVersion: string | null;
  readonly architecture: string | null;
  readonly reason: string | null;
  /** Immutable digest the images were resolved to, when known. */
  readonly digest?: string | null;
}

/** Verifies the daemon is reachable before any container work is attempted. */
export async function probeDocker(runner: CommandRunner): Promise<DockerAvailability> {
  try {
    const outcome = await runner(["info", "--format", "{{.ServerVersion}}|{{.Architecture}}"], 30_000);
    if (outcome.timedOut) {
      return { available: false, serverVersion: null, architecture: null, reason: "docker info timed out" };
    }
    if (outcome.exitCode !== 0) {
      return {
        available: false,
        serverVersion: null,
        architecture: null,
        reason: (outcome.stderr || outcome.stdout).trim().slice(0, 500) || `docker info exited ${outcome.exitCode}`
      };
    }
    const [serverVersion, architecture] = outcome.stdout.trim().split("|");
    return {
      available: true,
      serverVersion: serverVersion ?? null,
      architecture: architecture ?? null,
      reason: null
    };
  } catch (error) {
    return {
      available: false,
      serverVersion: null,
      architecture: null,
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

/**
 * Resolves a local image to its immutable digest. Uses the image ID when no repo digest exists,
 * so a locally built fixture image still gets a stable immutable identity.
 */
export async function resolveImageDigest(
  runner: CommandRunner,
  imageReference: string
): Promise<{ readonly digest: string; readonly imageId: string }> {
  const format =
    '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}none{{end}}|{{.Id}}|{{.Os}}/{{.Architecture}}';
  const line = await requireSuccess(runner, ["image", "inspect", imageReference, "--format", format], 60_000, `docker image inspect ${imageReference}`);
  const [repoDigest, imageId, platform] = line.split("|");
  if (!imageId || !imageId.startsWith("sha256:")) {
    throw new InfrastructureFailure(`could not resolve an immutable id for image ${imageReference}`);
  }
  if (platform && !platform.startsWith("linux/")) {
    throw new InfrastructureFailure(`image ${imageReference} is not a linux image (${platform})`);
  }
  if (repoDigest && repoDigest.startsWith("sha256:")) {
    return { digest: repoDigest, imageId };
  }
  // A locally built image has no RepoDigest; its image ID is still content-addressed and immutable.
  return { digest: imageId, imageId };
}
