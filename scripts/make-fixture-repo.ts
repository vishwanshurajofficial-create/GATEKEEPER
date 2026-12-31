#!/usr/bin/env node
/**
 * Creates the controlled fixture Git repository used by the Mission 002 acceptance run.
 *
 * Two commits, one deliberate defect:
 *   base: totalCents applies the discount as a percentage (suite passes)
 *   pr:   the discount is applied as a flat cent amount (one test fails)
 *
 * Every commit is made with an explicit author/committer and with hooks, signing and filters
 * disabled, so the resulting SHAs are deterministic and no repository tooling can run.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";

const FIXTURE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "vitest-basic");

export const FIXTURE_AUTHOR = {
  name: "GATEKEEPER Fixture",
  email: "fixture@gatekeeper.invalid",
  date: "2026-01-01T00:00:00.000Z"
};

const DEFECT = `export interface LineItem {
  readonly sku: string;
  readonly priceCents: number;
  readonly quantity: number;
}

/** Adds line items and applies a discount to the sum. */
export function totalCents(items: readonly LineItem[], discountPercent = 0): number {
  if (discountPercent < 0 || discountPercent > 100) {
    throw new RangeError(\`discountPercent must be between 0 and 100, got \${discountPercent}\`);
  }
  const subtotal = items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
  // Deliberate defect: the discount is subtracted as a flat cent amount, not as a percentage.
  return subtotal - discountPercent;
}
`;

/**
 * Absolute directories only: an inherited PATH can carry `.` or a relative entry, which is how a
 * fixture build picks up a shadowed `git` from the working tree.
 */
const TRUSTED_PATH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] as const;

/**
 * The restricted PATH handed to `git`, or an error naming the problem.
 *
 * Only `dirs` is consulted, in its own fixed order; the inherited PATH is never read, so a relative
 * or workspace-relative entry cannot shadow the binary. Several trusted directories may hold `git`
 * (homebrew and `/usr/bin` both do on macOS) — that is not ambiguity, because the order here is the
 * order the process uses.
 */
export function trustedGitPath(dirs: readonly string[] = TRUSTED_PATH_DIRS): string {
  const relative = dirs.filter((dir) => !dir.startsWith("/"));
  if (relative.length > 0) {
    throw new Error(`git PATH entries must be absolute: ${relative.join(", ")}`);
  }
  const found = dirs.some((dir) => {
    try {
      accessSync(`${dir}/git`, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!found) {
    throw new Error(`git is not installed in any trusted directory (${dirs.join(":")})`);
  }
  return dirs.join(":");
}

/** Absolute path to the `git` executable in a trusted directory, never the inherited PATH. */
export function trustedGitExecutable(dirs: readonly string[] = TRUSTED_PATH_DIRS): string {
  const gitDir = dirs.find((dir) => {
    try {
      accessSync(`${dir}/git`, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!gitDir) {
    throw new Error(`git is not installed in any trusted directory (${dirs.join(":")})`);
  }
  return `${gitDir}/git`;
}

function git(repositoryPath: string, args: readonly string[]): string {
  const result = spawnSync(
    trustedGitExecutable(),
    ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-C", repositoryPath, ...args],
    {
      encoding: "utf8",
      env: {
        PATH: trustedGitPath(),
        HOME: repositoryPath,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_AUTHOR_NAME: FIXTURE_AUTHOR.name,
        GIT_AUTHOR_EMAIL: FIXTURE_AUTHOR.email,
        GIT_AUTHOR_DATE: FIXTURE_AUTHOR.date,
        GIT_COMMITTER_NAME: FIXTURE_AUTHOR.name,
        GIT_COMMITTER_EMAIL: FIXTURE_AUTHOR.email,
        GIT_COMMITTER_DATE: FIXTURE_AUTHOR.date
      }
    }
  );
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

export interface FixtureRepository {
  readonly path: string;
  readonly baseSha: string;
  readonly prSha: string;
}

/** Builds the fixture repository. The caller owns cleanup of `path`. */
export function createFixtureRepository(): FixtureRepository {
  const path = mkdtempSync(join(tmpdir(), "gatekeeper-fixture-"));
  git(path, ["init", "--quiet", "--initial-branch=main"]);
  copyFixture(path);

  git(path, ["add", "--all", "--force"]);
  git(path, ["commit", "--quiet", "--no-verify", "-m", "base: percentage discount"]);
  const baseSha = git(path, ["rev-parse", "HEAD"]);

  writeFileSync(join(path, "src", "cart.ts"), DEFECT, "utf8");
  git(path, ["add", "--all", "--force"]);
  git(path, ["commit", "--quiet", "--no-verify", "-m", "pr: apply the discount as a flat amount"]);
  const prSha = git(path, ["rev-parse", "HEAD"]);

  if (baseSha === prSha) {
    throw new Error("fixture repository produced identical commits");
  }
  return { path, baseSha, prSha };
}

/** Copies the fixture's committed content, minus any node_modules the host may have created. */
function copyFixture(destination: string): void {
  for (const relative of ["package.json", "package-lock.json", "tsconfig.json", "vitest.config.ts", "src"]) {
    const source = join(FIXTURE_SOURCE, relative);
    if (!existsSync(source)) {
      continue;
    }
    const target = join(destination, relative);
    mkdirSync(relative === "src" ? target : dirname(target), { recursive: true });
    cpSync(source, target, { recursive: true, filter: (from) => !from.split("/").includes("node_modules") });
  }
}

export function removeFixtureRepository(path: string): void {
  rmSync(path, { recursive: true, force: true });
}
