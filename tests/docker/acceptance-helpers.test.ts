import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { dockerCommand, loadCapsules, logSummary } from "../../scripts/docker-acceptance.js";

/**
 * These helpers decide what the acceptance report claims about a run: which container command was
 * invoked, and whether the captured log actually contains a verdict. Getting them wrong would let a
 * run with no verdict read as a pass, so each branch is pinned here.
 */

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-accept-"));
  dirs.push(dir);
  return dir;
}

describe("loadCapsules", () => {
  it("reads capsule files and skips a half-written one", () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, "capsule-b.json"), JSON.stringify({ capsuleId: "b" }));
      writeFileSync(join(dir, "capsule-a.json"), JSON.stringify({ capsuleId: "a" }));
      writeFileSync(join(dir, "capsule-broken.json"), "{ not json");
      writeFileSync(join(dir, "notes.txt"), "ignored");

      const loaded = loadCapsules(dir);
      expect(loaded.map((entry) => (entry.capsule as { capsuleId: string }).capsuleId)).toEqual(["a", "b"]);
      // The unreadable capsule is dropped rather than crashing the report.
      expect(loaded.length).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns an empty list for a directory holding no capsules", () => {
    const dir = tempDir();
    try {
      expect(loadCapsules(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dockerCommand", () => {
  it("finds the container invocation line wherever it sits in the log", () => {
    const log = "preamble\nexit=0 timedOut=false\n$ docker run --rm image npx vitest\n--- stdout ---\nok";
    expect(dockerCommand(log)).toBe("$ docker run --rm image npx vitest");
  });

  it("returns null when no invocation was captured", () => {
    expect(dockerCommand("--- stdout ---\nnothing here")).toBeNull();
  });

  it("ignores a docker line that is not an invocation", () => {
    expect(dockerCommand("docker run without prompt")).toBeNull();
  });
});

describe("logSummary", () => {
  it("returns the vitest summary line when one was captured", () => {
    const log = " RUN v3\n\n   Tests  4 passed (4)\n";
    expect(logSummary(log)).toBe("Tests  4 passed (4)");
  });

  it("reports the reporter failure instead of a verdict", () => {
    expect(logSummary("[REPORTER] vitest exited 1 with no JSON")).toBe("no verdict: vitest exited 1 with no JSON");
  });

  it("falls back to the harness message", () => {
    expect(logSummary("[harness] vitest is not installed in this image")).toBe(
      "no verdict: vitest is not installed in this image"
    );
  });

  it("states plainly when nothing was captured at all", () => {
    expect(logSummary("")).toBe("no test summary captured");
  });

  it("does not treat an unrelated line as a summary", () => {
    expect(logSummary("Tests were not run")).toBe("no test summary captured");
  });
});
