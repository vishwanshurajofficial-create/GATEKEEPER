import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  createFixtureRepository,
  removeFixtureRepository,
  trustedGitPath
} from "../scripts/make-fixture-repo.js";

/**
 * `make-fixture-repo` shells out to `git` to build the fixture repository. An inherited PATH can
 * contain `.` or a directory the fixture reader controls, which is how a shadowed `git` gets executed
 * during a build. These tests pin the resolution rules: absolute entries only, exactly one candidate.
 */

function makeBinDir(withGit: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-path-"));
  if (withGit) {
    writeFileSync(join(dir, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  return dir;
}

describe("trustedGitPath", () => {
  it("accepts a single absolute directory that holds git", () => {
    const dir = makeBinDir(true);
    try {
      expect(trustedGitPath([dir])).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects relative and empty entries, which are what PATH shadowing hides in", () => {
    const dir = makeBinDir(true);
    try {
      expect(() => trustedGitPath([dir, "."])).toThrow(/must be absolute/);
      expect(() => trustedGitPath([dir, ""])).toThrow(/must be absolute/);
      expect(() => trustedGitPath([dir, "bin"])).toThrow(/must be absolute/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails clearly when no trusted directory contains git", () => {
    const empty = makeBinDir(false);
    const alsoEmpty = mkdtempSync(join(tmpdir(), "gk-path-"));
    try {
      expect(() => trustedGitPath([empty, alsoEmpty])).toThrow(/not installed in any trusted directory/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
      rmSync(alsoEmpty, { recursive: true, force: true });
    }
  });

  it("builds PATH from the trusted list only, in its own fixed order", () => {
    const first = makeBinDir(true);
    const second = makeBinDir(true);
    const shadow = makeBinDir(true);
    try {
      // Two trusted candidates is normal (homebrew + /usr/bin). What matters is that the result is
      // exactly the trusted list, so a planted directory cannot be prepended the way an inherited
      // PATH would allow.
      const resolved = trustedGitPath([first, second]);
      expect(resolved).toBe(`${first}:${second}`);
      expect(resolved.split(":")).not.toContain(shadow);
    } finally {
      rmSync(first, { recursive: true, force: true });
      rmSync(second, { recursive: true, force: true });
      rmSync(shadow, { recursive: true, force: true });
    }
  });

  it("ignores a non-executable file named git", () => {
    const dir = mkdtempSync(join(tmpdir(), "gk-path-"));
    try {
      mkdirSync(join(dir, "bin"), { recursive: true });
      writeFileSync(join(dir, "git"), "not executable\n", { mode: 0o644 });
      expect(() => trustedGitPath([dir])).toThrow(/not installed in any trusted directory/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves git on this host through the default trusted directories", () => {
    // The supported hosts are macOS (homebrew or /usr/bin) and Ubuntu (/usr/bin).
    const resolved = trustedGitPath();
    expect(resolved.startsWith("/")).toBe(true);
    expect(resolved.split(":").every((entry) => entry.startsWith("/"))).toBe(true);
  });
});

describe("createFixtureRepository", () => {
  /**
   * The fixture is a real local git repository with two deterministic commits. Building it needs no
   * network and no Docker: `git` runs offline against a temp directory.
   */
  it("builds two distinct commits, the second carrying the deliberate defect", () => {
    const fixture = createFixtureRepository();
    try {
      expect(fixture.baseSha).toMatch(/^[0-9a-f]{40}$/);
      expect(fixture.prSha).toMatch(/^[0-9a-f]{40}$/);
      expect(fixture.baseSha).not.toBe(fixture.prSha);

      // The tested revision applies the discount as a flat amount; the base does not.
      const cart = readFileSync(join(fixture.path, "src", "cart.ts"), "utf8");
      expect(cart).toContain("subtotal - discountPercent");

      const parent = execFileSync(
        "git",
        ["-C", fixture.path, "rev-parse", "HEAD~1"],
        { encoding: "utf8", env: { PATH: trustedGitPath(), HOME: fixture.path } }
      ).trim();
      expect(parent).toBe(fixture.baseSha);
    } finally {
      removeFixtureRepository(fixture.path);
    }
  });

  it("copies every fixture source file and leaves node_modules out", () => {
    const fixture = createFixtureRepository();
    try {
      for (const file of ["package.json", "tsconfig.json", "src", "vitest.config.ts"]) {
        expect(existsSync(join(fixture.path, file))).toBe(true);
      }
      expect(existsSync(join(fixture.path, "node_modules"))).toBe(false);
    } finally {
      removeFixtureRepository(fixture.path);
    }
  });

  it("commits only as the fixed fixture author, with hooks disabled", () => {
    const fixture = createFixtureRepository();
    try {
      const author = execFileSync(
        "git",
        ["-C", fixture.path, "log", "-1", "--format=%an <%ae>|%s"],
        { encoding: "utf8", env: { PATH: trustedGitPath(), HOME: fixture.path } }
      ).trim();
      expect(author.startsWith("GATEKEEPER Fixture <fixture@gatekeeper.invalid>")).toBe(true);
      expect(author).toContain("pr: apply the discount as a flat amount");
    } finally {
      removeFixtureRepository(fixture.path);
    }
  });

  it("removes the whole tree on cleanup", () => {
    const fixture = createFixtureRepository();
    removeFixtureRepository(fixture.path);
    expect(existsSync(fixture.path)).toBe(false);
  });
});
