import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createFixtureRepository,
  removeFixtureRepository,
  trustedGitExecutable
} from "../scripts/make-fixture-repo.js";

const mockedSpawnSync = spawnSync as ReturnType<typeof vi.fn>;

vi.mock("node:child_process", () => ({
  spawnSync: vi.fn()
}));

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function makeBinDir(withGit: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-exec-"));
  dirs.push(dir);
  if (withGit) {
    writeFileSync(join(dir, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  return dir;
}

describe("trustedGitExecutable", () => {
  it("returns an absolute path to git in a trusted directory", () => {
    const dir = makeBinDir(true);
    try {
      expect(trustedGitExecutable([dir])).toBe(`${dir}/git`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves git on this host through the default trusted directories", () => {
    const resolved = trustedGitExecutable();
    expect(resolved.startsWith("/")).toBe(true);
    expect(resolved.endsWith("/git")).toBe(true);
    expect(existsSync(resolved)).toBe(true);
  });

  it("fails clearly when no trusted directory contains git", () => {
    const empty = makeBinDir(false);
    try {
      expect(() => trustedGitExecutable([empty])).toThrow(
        /not installed in any trusted directory/
      );
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("fixture spawn uses an absolute git path", () => {
  it("passes an absolute git executable path to spawnSync", () => {
    let callIndex = 0;
    vi.mocked(spawnSync).mockImplementation(() => {
      callIndex += 1;
      return { status: 0, stdout: `sha-${callIndex}`, stderr: "" } as never;
    });

    const fixture = createFixtureRepository();
    try {
      expect(fixture.baseSha).toMatch(/^sha-\d+$/);
      expect(fixture.prSha).toMatch(/^sha-\d+$/);
      expect(fixture.baseSha).not.toBe(fixture.prSha);

      const gitCalls = mockedSpawnSync.mock.calls.filter(
        (call) => typeof call[0] === "string" && String(call[0]).endsWith("/git")
      );
      expect(gitCalls.length).toBeGreaterThan(0);
      for (const call of gitCalls) {
        expect(String(call[0]).startsWith("/")).toBe(true);
        expect(String(call[0]).endsWith("/git")).toBe(true);
      }
    } finally {
      removeFixtureRepository(fixture.path);
    }
  });
});
