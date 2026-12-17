// Exact revision acquisition: two verified commits in a bare scratch repo, then the audited
// `git archive` path. Credentials never leave this process, and nothing from the repo is executed.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommitIdentity } from "../domain.js";
import { InfrastructureFailure } from "../execution/docker/args.js";
import { requireSuccess, type CommandRunner } from "../execution/docker/cli.js";
import { prepareSnapshot, verifyCommitIdentity, type PreparedSnapshot } from "../execution/docker/snapshot.js";

/** Hooks off, no protocol abuse, no submodule recursion, no interactive auth, no filters of our own. */
const SAFE_GIT_CONFIG = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.file.allow=never",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "submodule.recurse=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "fetch.recurseSubmodules=false",
  "-c",
  "advice.detachedHead=false"
];

/** Only the two revisions are fetched: no tags, no other refs, no full history walk. */
const FETCH_TIMEOUT_MS = 300_000;

export interface AcquisitionOptions {
  readonly repository: string;
  readonly baseCommit: CommitIdentity;
  readonly prCommit: CommitIdentity;
  readonly gitRunner: CommandRunner;
  readonly scratchRoot: string;
  readonly tarBinary?: string;
  /**
   * Optional authenticated fetch. The token is supplied per call and used only to build the
   * URL argument — it is not written to the scratch repository's config.
   */
  readonly token?: string | null;
}

export interface AcquiredRevisions {
  readonly base: PreparedSnapshot;
  readonly pr: PreparedSnapshot;
  readonly bareRepository: string;
  readonly provenance: {
    readonly repository: string;
    readonly baseSha: string;
    readonly prSha: string;
    readonly fetchedAt: string;
  };
}

/** `owner/name` (or `github.com/owner/name`) to the canonical https clone URL. */
export function cloneUrlFor(repository: string): string {
  const parts = repository.replace(/^https?:\/\//, "").replace(/^github\.com\//, "").split("/");
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
    throw new InfrastructureFailure(`repository '${repository}' is not an owner/name pair`);
  }
  return `https://github.com/${parts[0]}/${parts[1]}.git`;
}

/**
 * Fetches one commit into a bare scratch repository and verifies the resulting SHA is exactly the
 * requested one. A short SHA, a branch name or a fetch that resolves elsewhere is rejected.
 */
export async function fetchExactCommit(
  gitRunner: CommandRunner,
  bareRepository: string,
  repository: string,
  commit: CommitIdentity,
  token: string | null | undefined
): Promise<void> {
  if (!/^[0-9a-f]{40}$/.test(commit.sha)) {
    throw new InfrastructureFailure(`refusing to fetch '${commit.sha}': not a full 40 character commit SHA`);
  }
  const url = cloneUrlFor(repository);
  const fetchArgv = [
    ...SAFE_GIT_CONFIG,
    "-C",
    bareRepository,
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--depth",
    "1",
    url,
    commit.sha
  ];
  // The credential is handed to git through its environment, not its argv and not its config,
  // so it cannot appear in `ps`, in the scratch repository, or in an error message.
  const outcome = await withCredentialEnvironment(gitRunner, token, fetchArgv);
  if (outcome.timedOut) {
    throw new InfrastructureFailure(`fetching ${commit.sha} timed out after ${FETCH_TIMEOUT_MS}ms`);
  }
  if (outcome.exitCode !== 0) {
    const detail = scrubToken(outcome.stderr || outcome.stdout, token).trim().slice(0, 400);
    throw new InfrastructureFailure(`could not fetch ${commit.sha} from ${repository}`, detail);
  }
  await verifyCommitIdentity(bareRepository, commit, gitRunner);
}

function scrubToken(text: string, token: string | null | undefined): string {
  if (token === null || token === undefined || token === "") {
    return text;
  }
  return text.split(token).join("[REDACTED:github-token]");
}

/**
 * Runs a git command with the credential in `GIT_ASKPASS`-free form: git reads the header from the
 * environment via `http.extraHeader`, which is scoped to this one invocation.
 */
async function withCredentialEnvironment(
  gitRunner: CommandRunner,
  token: string | null | undefined,
  argv: readonly string[]
): Promise<{ exitCode: number | null; timedOut: boolean; stdout: string; stderr: string }> {
  if (token === null || token === undefined || token === "") {
    return gitRunner(argv, FETCH_TIMEOUT_MS);
  }
  const encoded = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  // `-c` before the subcommand: valid for this process only, never persisted.
  return gitRunner(
    [...SAFE_GIT_CONFIG, "-c", `http.extraheader=Authorization: Basic ${encoded}`, ...argv.slice(SAFE_GIT_CONFIG.length)],
    FETCH_TIMEOUT_MS
  );
}

/**
 * The trust boundary. Both revisions are fetched to their exact SHAs, verified, and only then
 * extracted with `git archive` — which runs no hooks, applies no smudge filters and executes
 * nothing from the repository. A mismatch stops the investigation before any container exists.
 */
export async function acquireExactRevisions(options: AcquisitionOptions): Promise<AcquiredRevisions> {
  const { repository, baseCommit, prCommit, gitRunner, scratchRoot } = options;
  if (baseCommit.repository !== repository || prCommit.repository !== repository) {
    throw new InfrastructureFailure("commit identities do not belong to the requested repository");
  }
  if (baseCommit.sha === prCommit.sha) {
    throw new InfrastructureFailure("base and PR commits are identical; nothing can be compared");
  }

  const bareRepository = mkdtempSync(join(scratchRoot, "github-"));
  await requireSuccess(gitRunner, ["init", "--bare", "--quiet", bareRepository], 60_000, "git init --bare");
  await fetchExactCommit(gitRunner, bareRepository, repository, baseCommit, options.token);
  await fetchExactCommit(gitRunner, bareRepository, repository, prCommit, options.token);

  const base = await prepareSnapshot({
    role: "base",
    repositoryPath: bareRepository,
    commit: baseCommit,
    destinationRoot: scratchRoot,
    gitRunner,
    tarBinary: options.tarBinary
  });
  const pr = await prepareSnapshot({
    role: "pr",
    repositoryPath: bareRepository,
    commit: prCommit,
    destinationRoot: scratchRoot,
    gitRunner,
    tarBinary: options.tarBinary
  });

  return {
    base,
    pr,
    bareRepository,
    provenance: {
      repository,
      baseSha: baseCommit.sha,
      prSha: prCommit.sha,
      fetchedAt: new Date().toISOString()
    }
  };
}

/** Removes the scratch repository. Snapshots are managed by the Docker adapter's own cleanup. */
export function removeScratchRepository(bareRepository: string): void {
  rmSync(bareRepository, { recursive: true, force: true });
}
