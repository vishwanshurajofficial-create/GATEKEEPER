import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs, main } from "../scripts/gatekeeper.js";
import { fetchPrMetadata, type PrRef } from "../src/github/pr.js";
import { isolatePrRepository, normalizeGithubRemote } from "../src/github/checkout.js";
import { gitEnv, type CommandRunner } from "../src/execution/docker/cli.js";
import { runProcess, type ProcessOutcome } from "../src/execution/docker/process.js";

const BASE_SHA = "018b4d9c518e9ee6020415f021c3b1858e700e8e";
const HEAD_SHA = "535d42dd5582c35ccc313774a96e5a4c852cf8ac";

function okProcess(stdout: string, exitCode = 0): ProcessOutcome {
  return { exitCode, stdout, stderr: "", timedOut: false, durationMs: 0, signal: null, stdoutTruncated: false, stderrTruncated: false };
}

function failingProcess(exitCode = 128, stderr = "fatal: repository not found"): ProcessOutcome {
  return { exitCode, stdout: "", stderr, timedOut: false, durationMs: 0, signal: null, stdoutTruncated: false, stderrTruncated: false };
}

const PR_METADATA_JSON = JSON.stringify({
  number: 123,
  url: "https://github.com/owner/repo/pull/123",
  baseRefName: "main",
  baseRefOid: BASE_SHA,
  headRefName: "feature-branch",
  headRefOid: HEAD_SHA,
  author: { login: "pr-author" },
  title: "Add feature",
  state: "open",
  repository: { html_url: "https://github.com/owner/repo" },
  headRepositoryOwner: { login: "owner" },
  headRepository: { html_url: "https://github.com/owner/repo" }
});

let tempDirs: string[] = [];
beforeEach(() => {
  tempDirs = [];
});
afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-pr-test-"));
  tempDirs.push(dir);
  return dir;
}

function ghRunner(stdout: string, exitCode = 0): CommandRunner {
  return async (argv) => {
    if (argv[0] === "pr" && argv[1] === "view") {
      return okProcess(stdout, exitCode);
    }
    return okProcess("", 0);
  };
}

describe("normalizeGithubRemote", () => {
  it("accepts a plain https://github.com/owner/repo URL", () => {
    expect(normalizeGithubRemote("https://github.com/owner/repo")).toBe("https://github.com/owner/repo.git");
  });

  it("accepts a https://github.com/owner/repo.git URL", () => {
    expect(normalizeGithubRemote("https://github.com/owner/repo.git")).toBe("https://github.com/owner/repo.git");
  });

  it("rejects a non-https protocol", () => {
    expect(() => normalizeGithubRemote("http://github.com/owner/repo.git")).toThrow(/protocol must be https/);
    expect(() => normalizeGithubRemote("git://github.com/owner/repo.git")).toThrow(/protocol must be https/);
    expect(() => normalizeGithubRemote("ssh://git@github.com/owner/repo.git")).toThrow(/protocol must be https/);
  });

  it("rejects a non-github.com host", () => {
    expect(() => normalizeGithubRemote("https://gitlab.com/owner/repo.git")).toThrow(/remote host must be github.com/);
    expect(() => normalizeGithubRemote("https://evil.com/owner/repo.git")).toThrow(/remote host must be github.com/);
  });

  it("rejects userinfo", () => {
    expect(() => normalizeGithubRemote("https://user:pass@github.com/owner/repo.git")).toThrow(/userinfo/);
    expect(() => normalizeGithubRemote("https://user@github.com/owner/repo.git")).toThrow(/userinfo/);
  });

  it("rejects a port", () => {
    expect(() => normalizeGithubRemote("https://github.com:8443/owner/repo.git")).toThrow(/must not contain a port/);
  });

  it("rejects a query string", () => {
    expect(() => normalizeGithubRemote("https://github.com/owner/repo.git?x=1")).toThrow(/query string/);
  });

  it("rejects a fragment", () => {
    expect(() => normalizeGithubRemote("https://github.com/owner/repo.git#section")).toThrow(/fragment/);
  });

  it("rejects encoded separators", () => {
    expect(() => normalizeGithubRemote("https://github.com/owner%2Frepo.git")).toThrow(/encoded separators/);
    expect(() => normalizeGithubRemote("https://github.com/owner%2frepo.git")).toThrow(/encoded separators/);
    expect(() => normalizeGithubRemote("https://github.com/owner%5Crepo.git")).toThrow(/encoded separators/);
    expect(() => normalizeGithubRemote("https://github.com/owner%5crepo.git")).toThrow(/encoded separators/);
  });

  it("rejects backslashes", () => {
    expect(() => normalizeGithubRemote("https://github.com/owner\\repo.git")).toThrow(/backslashes/);
  });

  it("rejects wrong number of path segments", () => {
    expect(() => normalizeGithubRemote("https://github.com/owner.git")).toThrow(/exactly \/owner\/repo/);
    expect(() => normalizeGithubRemote("https://github.com/owner/repo/extra.git")).toThrow(/exactly \/owner\/repo/);
    expect(() => normalizeGithubRemote("https://github.com/")).toThrow(/exactly \/owner\/repo/);
  });

  it("rejects invalid characters in owner/repo", () => {
    expect(() => normalizeGithubRemote("https://github.com/own er/repo.git")).toThrow(/invalid characters/);
    expect(() => normalizeGithubRemote("https://github.com/owner/rep o.git")).toThrow(/invalid characters/);
  });

  it("rejects malformed URLs", () => {
    expect(() => normalizeGithubRemote("not-a-url")).toThrow(/invalid remote URL/);
    expect(() => normalizeGithubRemote("")).toThrow(/invalid remote URL/);
    expect(() => normalizeGithubRemote("https://")).toThrow(/invalid remote URL/);
  });

  it("returns a normalized canonical remote", () => {
    expect(normalizeGithubRemote("https://github.com/My-Repo.Owner/repo_name.git")).toBe(
      "https://github.com/My-Repo.Owner/repo_name.git"
    );
  });
});

describe("fetchPrMetadata", () => {
  it("returns full PR metadata including both 40-character SHAs", async () => {
    const metadata = await fetchPrMetadata("owner/repo#123", { ghRunner: ghRunner(PR_METADATA_JSON) });
    expect(metadata.owner).toBe("owner");
    expect(metadata.repo).toBe("repo");
    expect(metadata.number).toBe(123);
    expect(metadata.baseSha).toBe(BASE_SHA);
    expect(metadata.headSha).toBe(HEAD_SHA);
    expect(metadata.baseSha.length).toBe(40);
    expect(metadata.headSha.length).toBe(40);
    expect(metadata.author).toBe("pr-author");
    expect(metadata.state).toBe("open");
    expect(metadata.headRepositoryUrl).toBe("https://github.com/owner/repo");
  });

  it("uses gh pr view NUMBER --repo OWNER/REPO argument-array syntax", async () => {
    const calls: string[][] = [];
    const metadata = await fetchPrMetadata("owner/repo#123", {
      ghRunner: async (argv) => {
        calls.push([...argv]);
        return okProcess(PR_METADATA_JSON);
      }
    });
    expect(metadata.number).toBe(123);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(6);
    expect(calls[0]!.slice(0, 5)).toEqual(["pr", "view", "123", "--repo", "owner/repo"]);
  });

  it("requests only supported gh pr view JSON fields", async () => {
    let calledArgv: readonly string[] = [];
    await fetchPrMetadata("owner/repo#123", {
      ghRunner: async (argv) => {
        calledArgv = argv;
        return okProcess(PR_METADATA_JSON);
      }
    });
    const jsonFlag = calledArgv[5]!;
    expect(jsonFlag.startsWith("--json=")).toBe(true);
    const fields = jsonFlag.slice("--json=".length).split(",");
    expect(fields).toEqual([
      "number",
      "url",
      "baseRefName",
      "baseRefOid",
      "headRefName",
      "headRefOid",
      "author",
      "title",
      "state",
      "headRepositoryOwner",
      "headRepository"
    ]);
    expect(fields).not.toContain("repository");
  });

  it("gives gh HOME and GH_CONFIG_DIR without inheriting token variables", async () => {
    const dir = tempDir();
    const capturePath = join(dir, "capture.json");
    const scriptPath = join(dir, "fake-gh.mjs");
    writeFileSync(
      scriptPath,
      [
        `#!${process.execPath}`,
        'import { writeFileSync } from "node:fs";',
        `writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv: process.argv.slice(2), home: process.env.HOME ?? null, ghConfigDir: process.env.GH_CONFIG_DIR ?? null, ghToken: process.env.GH_TOKEN ?? null, githubToken: process.env.GITHUB_TOKEN ?? null }));`,
        `process.stdout.write(${JSON.stringify(PR_METADATA_JSON)});`
      ].join("\n")
    );
    chmodSync(scriptPath, 0o755);

    const fakeToken = ["ghp", "x".repeat(36)].join("_");
    const original = {
      GATEKEEPER_GH_BIN: process.env.GATEKEEPER_GH_BIN,
      HOME: process.env.HOME,
      GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
      GH_TOKEN: process.env.GH_TOKEN,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN
    };
    const expectedHome = join(dir, "home");
    const expectedConfigDir = join(dir, "gh-config");
    process.env.GATEKEEPER_GH_BIN = scriptPath;
    process.env.HOME = expectedHome;
    process.env.GH_CONFIG_DIR = expectedConfigDir;
    process.env.GH_TOKEN = fakeToken;
    process.env.GITHUB_TOKEN = fakeToken;
    try {
      const metadata = await fetchPrMetadata("owner/repo#123");
      expect(metadata.baseSha).toBe(BASE_SHA);
      const captured = JSON.parse(readFileSync(capturePath, "utf8"));
      expect(captured.argv.slice(0, 5)).toEqual(["pr", "view", "123", "--repo", "owner/repo"]);
      expect(captured.home).toBe(expectedHome);
      expect(captured.ghConfigDir).toBe(expectedConfigDir);
      expect(captured.ghToken).toBeNull();
      expect(captured.githubToken).toBeNull();
      expect(JSON.stringify(captured)).not.toContain(fakeToken);
    } finally {
      for (const key of Object.keys(original) as Array<keyof typeof original>) {
        const value = original[key];
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  it("rejects an invalid PR reference", async () => {
    await expect(fetchPrMetadata("bogus", { ghRunner: ghRunner(PR_METADATA_JSON) })).rejects.toThrow(
      /expected OWNER\/REPO#NUMBER/
    );
  });

  it("rejects a missing base SHA", async () => {
    const bad = JSON.parse(PR_METADATA_JSON);
    delete bad.baseRefOid;
    await expect(
      fetchPrMetadata("owner/repo#123", { ghRunner: ghRunner(JSON.stringify(bad)) })
    ).rejects.toThrow(/base commit SHA/);
  });

  it("rejects a missing head SHA", async () => {
    const bad = JSON.parse(PR_METADATA_JSON);
    bad.headRefOid = null;
    await expect(
      fetchPrMetadata("owner/repo#123", { ghRunner: ghRunner(JSON.stringify(bad)) })
    ).rejects.toThrow(/head commit SHA/);
  });

  it("propagates gh failures as fetch failures", async () => {
    await expect(
      fetchPrMetadata("owner/repo#999", { ghRunner: ghRunner("", 128) })
    ).rejects.toThrow(/gh pr view/);
  });
});

describe("isolatePrRepository", () => {
  function makeGitRunner(behavior: {
    cloneFailure?: boolean;
    originHeadMissing?: boolean;
    baseResolvedSha?: string | null;
    headResolvedSha?: string | null;
  } = {}): CommandRunner {
    return async (argv) => {
      if (argv[0] === "clone") {
        return behavior.cloneFailure ? failingProcess(128) : okProcess("", 0);
      }
      if (argv.includes("fetch")) {
        if (behavior.originHeadMissing && argv.includes("origin") && argv.includes(HEAD_SHA)) {
          return failingProcess(1, "object not found");
        }
        return okProcess("", 0);
      }
      if (argv.includes("rev-parse")) {
        const shaArg = argv[argv.length - 1];
        const requested = shaArg.replace("^{commit}", "");
        if (requested === BASE_SHA && behavior.baseResolvedSha !== null) {
          return okProcess(behavior.baseResolvedSha ?? BASE_SHA, 0);
        }
        if (requested === HEAD_SHA && behavior.headResolvedSha !== null) {
          return okProcess(behavior.headResolvedSha ?? HEAD_SHA, 0);
        }
        return okProcess(requested, 0);
      }
      if (argv.includes("remote") && argv.includes("add")) {
        return okProcess("", 0);
      }
      return okProcess("", 0);
    };
  }

  it("clones, fetches both commits and verifies full SHAs", async () => {
    const isolated = await isolatePrRepository({
      owner: "owner",
      repo: "repo",
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      gitRunner: makeGitRunner()
    });
    expect(isolated.baseCommit.sha).toBe(BASE_SHA);
    expect(isolated.prCommit.sha).toBe(HEAD_SHA);
    expect(isolated.baseCommit.repository).toBe("https://github.com/owner/repo.git");
    isolated.cleanup();
  });

  it("rejects an inaccessible repository", async () => {
    await expect(
      isolatePrRepository({
        owner: "owner",
        repo: "repo",
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        gitRunner: makeGitRunner({ cloneFailure: true })
      })
    ).rejects.toThrow();
  });

  it("rejects a base SHA mismatch", async () => {
    await expect(
      isolatePrRepository({
        owner: "owner",
        repo: "repo",
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        gitRunner: makeGitRunner({ baseResolvedSha: "a".repeat(40) })
      })
    ).rejects.toThrow(/base SHA mismatch/);
  });

  it("rejects a head SHA mismatch", async () => {
    await expect(
      isolatePrRepository({
        owner: "owner",
        repo: "repo",
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        gitRunner: makeGitRunner({ headResolvedSha: "b".repeat(40) })
      })
    ).rejects.toThrow(/head SHA mismatch/);
  });

  it("fetches a forked PR head commit from the head repository", async () => {
    const forkUrl = "https://github.com/forker/repo.git";
    const calls: string[][] = [];
    const git: CommandRunner = async (argv) => {
      calls.push([...argv]);
      if (argv[0] === "clone") return okProcess("", 0);
      if (argv.includes("fetch") && argv.includes("origin") && argv.includes(HEAD_SHA)) {
        return failingProcess(1, "object not found");
      }
      if (argv.includes("fetch") && !argv.includes("origin")) {
        return okProcess("", 0);
      }
      if (argv.includes("rev-parse")) {
        const shaArg = argv[argv.length - 1];
        const sha = shaArg.replace("^{commit}", "");
        return okProcess(sha, 0);
      }
      if (argv.includes("remote") && argv.includes("add")) {
        return okProcess("", 0);
      }
      return okProcess("", 0);
    };
    const isolated = await isolatePrRepository({
      owner: "owner",
      repo: "repo",
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      headRepositoryUrl: forkUrl,
      gitRunner: git
    });
    expect(isolated.prCommit.sha).toBe(HEAD_SHA);
    expect(calls.some((a) => a.includes("remote") && a.includes("add") && a.includes(forkUrl))).toBe(true);
    isolated.cleanup();
  });

  it("rejects a head repository URL that is not HTTPS github.com", async () => {
    await expect(
      isolatePrRepository({
        owner: "owner",
        repo: "repo",
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        headRepositoryUrl: "https://evil.com/repo.git",
        gitRunner: makeGitRunner()
      })
    ).rejects.toThrow(/remote host must be github.com/);
  });

  it("rejects a head repository URL with a git protocol", async () => {
    await expect(
      isolatePrRepository({
        owner: "owner",
        repo: "repo",
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        headRepositoryUrl: "git://github.com/owner/repo.git",
        gitRunner: makeGitRunner()
      })
    ).rejects.toThrow(/protocol must be https/);
  });

  it("rejects a head repository URL with userinfo", async () => {
    await expect(
      isolatePrRepository({
        owner: "owner",
        repo: "repo",
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        headRepositoryUrl: "https://user:pass@github.com/owner/repo.git",
        gitRunner: makeGitRunner()
      })
    ).rejects.toThrow(/userinfo/);
  });

  it("isolates Git subprocesses from hostile config env (insteadOf protection)", () => {
    const env = gitEnv();
    expect(env.GIT_CONFIG_NOSYSTEM).toBe("1");
    expect(env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    // Hostile GIT_CONFIG_* overrides must not be present (GIT_CONFIG_NOSYSTEM/GIT_CONFIG_GLOBAL
    // are the intentional exceptions we set).
    for (const key of Object.keys(env)) {
      if (key === "GIT_CONFIG_NOSYSTEM" || key === "GIT_CONFIG_GLOBAL") continue;
      expect(key).not.toMatch(/^GIT_CONFIG/);
    }
    // SSH agent and credential env must not leak.
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.GIT_ASKPASS).toBeUndefined();
    expect(env.GIT_TERMINAL_PROMPT).toBeUndefined();
  });
});

describe("CLI arguments for --github-pr", () => {
  it("parses --github-pr with --command", () => {
    const args = parseArgs(["--github-pr", "owner/repo#123", "--command", "npm test"]);
    expect(args.error).toBeNull();
    expect(args.githubPr).toBe("owner/repo#123");
    expect(args.testCommand).toEqual(["npm", "test"]);
  });

  it("requires --command with --github-pr", () => {
    const args = parseArgs(["--github-pr", "owner/repo#123"]);
    expect(args.error).toContain("requires --command");
  });

  it("rejects combining --github-pr with --repository/--base/--pr", () => {
    const args = parseArgs([
      "--github-pr", "owner/repo#123",
      "--repository", "/tmp/repo", "--base", BASE_SHA, "--pr", HEAD_SHA, "--command", "npm test"
    ]);
    expect(args.error).toContain("cannot be combined");
  });
});

describe("main entry point with --github-pr", () => {
  it("exits non-zero when --github-pr is given without --command", async () => {
    const code = await main(["--github-pr", "owner/repo#123"]);
    expect(code).toBe(2);
  });

  it("exits non-zero when the GitHub CLI binary is missing", async () => {
    const original = process.env.GATEKEEPER_GH_BIN;
    process.env.GATEKEEPER_GH_BIN = "/nonexistent/gh";
    try {
      const code = await main([
        "--github-pr", "owner/repo#123",
        "--command", "npm test",
        "--out", tempDir()
      ]);
      expect(code).toBe(1);
    } finally {
      if (original === undefined) {
        delete process.env.GATEKEEPER_GH_BIN;
      } else {
        process.env.GATEKEEPER_GH_BIN = original;
      }
    }
  });
});
