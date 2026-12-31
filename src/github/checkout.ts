// Isolated checkout of a GitHub PR's base and head revisions.
// Everything happens in a fresh temp clone: the caller's working directory is never touched.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommitIdentity } from "../domain.js";
import { InfrastructureFailure } from "../execution/docker/args.js";
import { defaultGitRunner, requireSuccess, type CommandRunner } from "../execution/docker/cli.js";

const SAFE_GIT_CONFIG = [
  "-c", "core.hooksPath=/dev/null",
  "-c", "protocol.file.allow=never",
  "-c", "submodule.recurse=false",
  "-c", "core.fsmonitor=false",
  // Prevent Git from inheriting system/global credential helpers or URL rewrite rules.
  "-c", "credential.helper=",
  "-c", "remote.origin.uploadpack="
];

/** Returns a URL stripped of userinfo, port, query and fragment — safe to include in error messages. */
function redactRemoteUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "<unparseable>";
  }
  return `${parsed.protocol}//${parsed.hostname}${parsed.pathname}`;
}

// Validates a GitHub remote URL using Node's URL parser rather than a regex.
// Returns a normalized canonical remote; never returns the unchecked original.
export function normalizeGithubRemote(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new InfrastructureFailure(`invalid remote URL: ${redactRemoteUrl(url)}`);
  }

  // Protocol must be exactly https:.
  if (parsed.protocol !== "https:") {
    throw new InfrastructureFailure(`remote protocol must be https, got ${parsed.protocol}: ${redactRemoteUrl(url)}`);
  }

  // Hostname must be exactly github.com.
  if (parsed.hostname !== "github.com") {
    throw new InfrastructureFailure(`remote host must be github.com, got ${parsed.hostname}: ${redactRemoteUrl(url)}`);
  }

  // No username/password (userinfo).
  if (parsed.username !== "" || parsed.password !== "") {
    throw new InfrastructureFailure(`remote URL must not contain userinfo: ${redactRemoteUrl(url)}`);
  }

  // No port.
  if (parsed.port !== "") {
    throw new InfrastructureFailure(`remote URL must not contain a port: ${redactRemoteUrl(url)}`);
  }

  // No query string or fragment.
  if (parsed.search !== "") {
    throw new InfrastructureFailure(`remote URL must not contain a query string: ${redactRemoteUrl(url)}`);
  }
  if (parsed.hash !== "") {
    throw new InfrastructureFailure(`remote URL must not contain a fragment: ${redactRemoteUrl(url)}`);
  }

  // Reject backslashes anywhere in the URL string (Windows path escape).
  if (url.includes("\\")) {
    throw new InfrastructureFailure(`remote URL must not contain backslashes: ${redactRemoteUrl(url)}`);
  }

  // Reject percent-encoded separators that could confuse path parsing.
  if (/%2F|%2f|%5C|%5c/.test(url)) {
    throw new InfrastructureFailure(`remote URL must not contain encoded separators: ${redactRemoteUrl(url)}`);
  }

  // Path must be exactly /owner/repo with an optional .git suffix.
  const pathname = parsed.pathname;
  const segments = pathname.split("/").filter((segment) => segment !== "");
  if (segments.length !== 2) {
    throw new InfrastructureFailure(
      `remote path must be exactly /owner/repo, got ${segments.length} segment(s): ${redactRemoteUrl(url)}`
    );
  }
  const [owner, repo] = segments;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new InfrastructureFailure(`remote owner/repo contains invalid characters: ${redactRemoteUrl(url)}`);
  }

  // Normalize: canonical https://github.com/owner/repo.git (add .git only if missing).
  const normalized = `https://github.com/${owner}/${repo}`;
  return normalized.endsWith(".git") ? normalized : `${normalized}.git`;
}

export interface IsolatedPrRepository {
  readonly repositoryPath: string;
  readonly baseCommit: CommitIdentity;
  readonly prCommit: CommitIdentity;
  cleanup(): void;
}

/**
 * Clones the base repository into a fresh temp dir, fetches the exact base and head commits,
 * and verifies both full 40-character SHAs resolve to themselves.
 *
 * The head commit of a forked PR may live in the head repository (the fork), not the base
 * repository. When `headRepositoryUrl` differs from the base repository and the head commit is
 * not reachable from origin, it is fetched from the head repository.
 */
export async function isolatePrRepository(
  options: {
    readonly owner: string;
    readonly repo: string;
    readonly baseSha: string;
    readonly headSha: string;
    readonly headRepositoryUrl?: string | null;
    readonly gitRunner?: CommandRunner;
  }
): Promise<IsolatedPrRepository> {
  const git = options.gitRunner ?? defaultGitRunner;
  const scratchRoot = mkdtempSync(join(tmpdir(), "gatekeeper-pr-"));
  try {
    const baseRepositoryUrl = normalizeGithubRemote(
      `https://github.com/${options.owner}/${options.repo}.git`
    );
    await requireSuccess(
      git,
      ["clone", "--bare", baseRepositoryUrl, scratchRoot],
      300_000,
      `git clone ${options.owner}/${options.repo}`
    );
    await fetchCommit(git, scratchRoot, "origin", options.baseSha);
    const normalizedHeadRepositoryUrl =
      options.headRepositoryUrl !== null && options.headRepositoryUrl !== undefined
        ? normalizeGithubRemote(options.headRepositoryUrl)
        : null;
    const headFromFork =
      normalizedHeadRepositoryUrl !== null &&
      normalizedHeadRepositoryUrl.replace(/\.git$/, "") !== baseRepositoryUrl.replace(/\.git$/, "");
    try {
      await fetchCommit(git, scratchRoot, "origin", options.headSha);
    } catch {
      if (!headFromFork) {
        throw new Error(
          `head commit ${options.headSha} is not reachable from the base repository ${options.owner}/${options.repo}`
        );
      }
      const forkRemote = `gatekeeper-fork-${options.headSha.slice(0, 8)}`;
      await requireSuccess(
        git,
        [...SAFE_GIT_CONFIG, "-C", scratchRoot, "remote", "add", forkRemote, normalizedHeadRepositoryUrl!],
        60_000,
        `git remote add fork ${normalizedHeadRepositoryUrl}`
      );
      await fetchCommit(git, scratchRoot, forkRemote, options.headSha);
    }
    const baseResolved = await requireSuccess(
      git,
      [...SAFE_GIT_CONFIG, "-C", scratchRoot, "rev-parse", "--verify", `${options.baseSha}^{commit}`],
      30_000,
      `git rev-parse ${options.baseSha}`
    );
    const headResolved = await requireSuccess(
      git,
      [...SAFE_GIT_CONFIG, "-C", scratchRoot, "rev-parse", "--verify", `${options.headSha}^{commit}`],
      30_000,
      `git rev-parse ${options.headSha}`
    );
    if (baseResolved !== options.baseSha) {
      throw new InfrastructureFailure(
        `base SHA mismatch: requested ${options.baseSha} but the repository resolved ${baseResolved}`
      );
    }
    if (headResolved !== options.headSha) {
      throw new InfrastructureFailure(
        `head SHA mismatch: requested ${options.headSha} but the repository resolved ${headResolved}`
      );
    }
    return {
      repositoryPath: scratchRoot,
      baseCommit: { repository: baseRepositoryUrl, sha: options.baseSha, ref: `refs/remotes/origin/${options.baseSha}` },
      prCommit: { repository: baseRepositoryUrl, sha: options.headSha, ref: `refs/remotes/origin/${options.headSha}` },
      cleanup: () => rmSync(scratchRoot, { recursive: true, force: true })
    };
  } catch (error) {
    rmSync(scratchRoot, { recursive: true, force: true });
    throw error;
  }
}

async function fetchCommit(
  git: CommandRunner,
  repositoryPath: string,
  remote: string,
  sha: string
): Promise<void> {
  await requireSuccess(
    git,
    [...SAFE_GIT_CONFIG, "-C", repositoryPath, "fetch", remote, sha],
    300_000,
    `git fetch ${remote} ${sha}`
  );
}
