import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAcceptanceArgs } from "../../scripts/docker-acceptance.js";

const SCRIPT = resolve(__dirname, "../../scripts/docker-acceptance.ts");
const TSX = resolve(__dirname, "../../node_modules/.bin/tsx");

describe("acceptance arguments", () => {
  it("maps capsules to the full acceptance operation and an optional output directory", () => {
    expect(parseAcceptanceArgs([])).toEqual({ mode: "acceptance", outDir: resolve("capsules") });
    expect(parseAcceptanceArgs(["capsules"])).toEqual({ mode: "acceptance", outDir: resolve("capsules") });
    expect(parseAcceptanceArgs(["capsules", "out"])).toEqual({ mode: "acceptance", outDir: resolve("out") });
  });

  it("keeps report evidence-only", () => {
    expect(parseAcceptanceArgs(["report"])).toEqual({ mode: "report" });
  });

  it("rejects an unknown command instead of silently running the full sequence", () => {
    for (const argv of [["bogus"], ["--help"], ["Capsules"], ["report", "extra"], ["capsules", "a", "b"]]) {
      const parsed = parseAcceptanceArgs(argv);
      expect(parsed).toHaveProperty("error");
      expect((parsed as { error: string }).error).toMatch(/usage: docker-acceptance\.ts/);
    }
  });
});

describe("unknown arguments cannot reach docker", () => {
  it("exits non-zero without invoking the docker binary or building an image", () => {
    const dir = mkdtempSync(join(tmpdir(), "gk-acceptance-arg-"));
    const marker = join(dir, "docker-calls.log");
    const fakeDocker = join(dir, "fake-docker");
    // Any docker invocation appends its argv here, so the file's absence proves nothing ran.
    writeFileSync(fakeDocker, `#!/bin/sh\necho "$@" >> "${marker}"\nexit 1\n`);
    chmodSync(fakeDocker, 0o755);

    const run = (args: readonly string[]) => {
      try {
        execFileSync(TSX, [SCRIPT, ...args], {
          env: { ...process.env, GATEKEEPER_DOCKER_BIN: fakeDocker },
          stdio: "pipe",
          timeout: 60_000
        });
        return 0;
      } catch (error: unknown) {
        return (error as { status?: number }).status ?? -1;
      }
    };

    for (const args of [["bogus"], ["--help"], ["nonsense", "capsules"]]) {
      expect(run(args)).toBe(2);
      expect(existsSync(marker)).toBe(false);
    }
  }, 180_000);
});
