// Revision preparation. Extracts committed content only: no hooks, no filters, no repo scripts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommitIdentity } from "../../domain.js";
import { InfrastructureFailure } from "./args.js";
import { requireSuccess, type CommandRunner } from "./cli.js";
import { runProcess } from "./process.js";

export interface PreparedSnapshot {
  readonly role: "base" | "pr";
  readonly root: string;
  readonly commit: CommitIdentity;
  readonly fileCount: number;
}

export interface SnapshotOptions {
  readonly role: "base" | "pr";
  readonly repositoryPath: string;
  readonly commit: CommitIdentity;
  readonly destinationRoot: string;
  readonly gitRunner: CommandRunner;
  /** Path to `tar`. Preparation is git-only; tar only unpacks the archive git produced. */
  readonly tarBinary?: string;
}

// Any Git command here runs with hooks disabled and with no chance of it fetching or filtering.
const SAFE_GIT_CONFIG = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.file.allow=never",
  "-c",
  "submodule.recurse=false",
  "-c",
  "core.fsmonitor=false"
];

/** Verifies that the local repository actually contains the requested commit. */
export async function verifyCommitIdentity(
  repositoryPath: string,
  commit: CommitIdentity,
  gitRunner: CommandRunner
): Promise<void> {
  const resolved = await requireSuccess(
    gitRunner,
    ["-c", "core.hooksPath=/dev/null", "-C", repositoryPath, "rev-parse", "--verify", `${commit.sha}^{commit}`],
    30_000,
    `git rev-parse ${commit.sha}`
  );
  if (resolved !== commit.sha) {
    throw new InfrastructureFailure(
      `commit identity mismatch: requested ${commit.sha} but the repository resolved ${resolved}`
    );
  }
}

/** True when a tar member would escape the extraction root. Checked before extracting anything. */
export function hasUnsafeTarEntry(listing: string): boolean {
  return listing
    .split("\n")
    .filter((line) => line.trim() !== "")
    .some((line) => {
      const name = line.split(/\s+/).slice(-1)[0] ?? "";
      return name.startsWith("/") || name.split("/").includes("..");
    });
}

/**
 * Extracts one revision into a fresh directory using `git archive`.
 * `git archive` reads committed objects only: it runs no hooks, applies no smudge filters and
 * executes nothing from the repository. Package installs and test commands happen later, in Docker.
 */
export async function prepareSnapshot(options: SnapshotOptions): Promise<PreparedSnapshot> {
  const { role, repositoryPath, commit, destinationRoot, gitRunner } = options;
  const tarBinary = options.tarBinary ?? "tar";
  await verifyCommitIdentity(repositoryPath, commit, gitRunner);

  const root = mkdtempSync(join(destinationRoot, `${role}-`));
  const archivePath = join(destinationRoot, `${role}-${commit.sha.slice(0, 12)}.tar`);
  await requireSuccess(
    gitRunner,
    [...SAFE_GIT_CONFIG, "-C", repositoryPath, "archive", "--format=tar", `--output=${archivePath}`, commit.sha],
    120_000,
    `git archive ${commit.sha}`
  );

  const listing = await runProcess([tarBinary, "-tf", archivePath], { timeoutMs: 60_000 });
  if (listing.exitCode !== 0) {
    throw new InfrastructureFailure("could not list the revision archive", listing.stderr);
  }
  if (hasUnsafeTarEntry(listing.stdout)) {
    throw new InfrastructureFailure(
      `refusing to extract ${commit.sha}: the archive contains a path that escapes the snapshot root`
    );
  }

  const extract = await runProcess(
    [tarBinary, "-xf", archivePath, "-C", root, "--no-same-owner", "--no-same-permissions"],
    { timeoutMs: 120_000 }
  );
  if (extract.exitCode !== 0) {
    throw new InfrastructureFailure("could not extract the revision archive", extract.stderr);
  }

  const fileCount = listing.stdout.split("\n").filter((line) => line.trim() !== "").length;
  // The snapshot is a mounted input, not a workspace: make it world-readable so uid 1000 can read it.
  await runProcess(["chmod", "-R", "a+rX", root], { timeoutMs: 60_000 });
  rmSync(archivePath, { force: true });
  return { role, root, commit, fileCount };
}
