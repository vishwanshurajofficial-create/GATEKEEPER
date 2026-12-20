import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";

import { runWorkerCli } from "../worker.js";
import { parseArgs } from "../worker.js";

/** Answers every turn with fixed text: no network, no credential, deterministic outcome. */
const scriptedProvider: ModelProvider = {
  id: "gateway",
  supports: ["text"] as const,
  async generate(_request: ModelRequest): Promise<ModelResponse> {
    return { content: "done" };
  }
};

/**
 * The worker CLI is what a `--task` run goes through. `parseArgs` is the trust boundary for argv,
 * so these tests pin its refusals as well as its accepted forms; `runWorkerCli` is exercised for the
 * empty-queue path, which must exit successfully without dispatching a model call.
 */

const dirs: string[] = [];

function tempStore(): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-worker-cli-"));
  dirs.push(dir);
  return join(dir, "runs.json");
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

describe("worker parseArgs", () => {
  it("requires --store", () => {
    expect(() => parseArgs([])).toThrow(/missing --store/);
    expect(() => parseArgs(["--task", "hello"])).toThrow(/missing --store/);
  });

  it("reads a value flag and treats a bare --json as a boolean", () => {
    const parsed = parseArgs(["--store", "/tmp/runs.json", "--json"]);
    expect(parsed.storePath).toBe("/tmp/runs.json");
    expect(parsed.json).toBe(true);
    expect(parsed.task).toBeUndefined();
    expect(parsed.maxRuns).toBeUndefined();
  });

  it("parses every accepted numeric flag", () => {
    const parsed = parseArgs([
      "--store",
      "/tmp/runs.json",
      "--task",
      "investigate",
      "--max-runs",
      "3",
      "--idle-timeout-ms",
      "250",
      "--recover-stale-after-ms",
      "60000"
    ]);
    expect(parsed.task).toBe("investigate");
    expect(parsed.maxRuns).toBe(3);
    expect(parsed.idleTimeoutMs).toBe(250);
    expect(parsed.recoverStaleAfterMs).toBe(60000);
    expect(parsed.json).toBe(false);
  });

  it("rejects a non-numeric numeric flag instead of silently treating it as absent", () => {
    expect(() => parseArgs(["--store", "s.json", "--max-runs", "many"])).toThrow(/--max-runs must be a number/);
    expect(() => parseArgs(["--store", "s.json", "--idle-timeout-ms", "soon"])).toThrow(/must be a number/);
  });

  it("ignores positionals", () => {
    const parsed = parseArgs(["stray", "--store", "s.json", "another"]);
    expect(parsed.storePath).toBe("s.json");
  });

  it("treats a flag followed by another flag as boolean, not as a value", () => {
    // `--task --json` must not set the task to the literal "--json".
    const parsed = parseArgs(["--store", "s.json", "--task", "--json"]);
    expect(parsed.task).toBeUndefined();
    expect(parsed.json).toBe(true);
  });
});

describe("runWorkerCli", () => {
  it("drains an empty queue and exits 0 without submitting a run", async () => {
    const store = tempStore();
    const original = process.argv;
    try {
      // No --task means nothing is queued: the worker idles out on the timeout it was given.
      process.argv = [
        "node",
        "worker.ts",
        "--store",
        store,
        "--max-runs",
        "1",
        "--idle-timeout-ms",
        "50",
        "--json"
      ];
      await expect(runWorkerCli()).resolves.toBe(0);
    } finally {
      process.argv = original;
    }
    // An empty cycle must not fabricate a run record.
    expect(existsSync(store)).toBe(false);
  }, 20_000);

  it("runs a queued --task to success and exits 0", async () => {
    const store = tempStore();
    const original = process.argv;
    const originalHome = process.env.OMEGA_HOME;
    try {
      process.env.OMEGA_HOME = join(store, "..", "home");
      process.argv = ["node", "worker.ts", "--store", store, "--task", "report the corpus", "--max-runs", "1", "--json"];
      await expect(runWorkerCli(scriptedProvider)).resolves.toBe(0);
    } finally {
      process.argv = original;
      if (originalHome === undefined) delete process.env.OMEGA_HOME;
      else process.env.OMEGA_HOME = originalHome;
    }
    // A completed run is persisted, so the store file now exists.
    expect(existsSync(store)).toBe(true);
  }, 60_000);
});
