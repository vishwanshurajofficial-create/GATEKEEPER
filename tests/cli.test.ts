import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main } from "../scripts/gatekeeper.js";
import { SCENARIOS } from "../src/execution/scenarios.js";

let outDir: string;
const capture = () => {
  const chunks: string[] = [];
  return { chunks, writeln: (line: string) => chunks.push(line) };
};

beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), "gatekeeper-cli-"));
});

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true });
});

describe("developer entry point", () => {
  it("runs a simulated investigation and reports what a developer needs", async () => {
    const original = process.stdout.write.bind(process.stdout);
    const written: string[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stdout.write;
    let code: number;
    try {
      code = await main(["--scenario", "pr-regression", "--out", outDir]);
    } finally {
      process.stdout.write = original;
    }
    const output = written.join("");
    expect(code).toBe(0);
    expect(output).toContain("Investigation id");
    expect(output).toContain("9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c");
    expect(output).toContain("1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d");
    expect(output).toContain("npx vitest run --reporter=json");
    expect(output).toContain("repetitions");
    expect(output).toContain("pr_regression");
    expect(output).toContain("SIMULATED");
    expect(output).toContain("integrity digest");
    expect(output).toMatch(/integrity digest\s+[0-9a-f]{64}/);
    expect(output).toContain(outDir);
  });

  it("lists the available scenarios", async () => {
    const original = process.stdout.write.bind(process.stdout);
    const written: string[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stdout.write;
    try {
      expect(await main(["scenarios"])).toBe(0);
    } finally {
      process.stdout.write = original;
    }
    expect(written.join("")).toContain("environment-mismatch");
  });

  it("prints usage and every scenario id with no arguments or --help", async () => {
    const captureMain = async (argv: string[]) => {
      const original = process.stdout.write.bind(process.stdout);
      const written: string[] = [];
      process.stdout.write = ((chunk: string | Uint8Array) => {
        written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        return true;
      }) as typeof process.stdout.write;
      try {
        return { code: await main(argv), output: written.join("") };
      } finally {
        process.stdout.write = original;
      }
    };

    const noArgs = await captureMain([]);
    const withHelp = await captureMain(["--help"]);
    const withShortHelp = await captureMain(["-h"]);

    expect(noArgs.code).toBe(0);
    expect(withHelp.code).toBe(0);
    expect(withShortHelp.code).toBe(0);
    expect(withHelp.output).toBe(noArgs.output);
    expect(withShortHelp.output).toBe(noArgs.output);
    expect(noArgs.output).toContain("Usage:");
    for (const id of Object.keys(SCENARIOS)) {
      expect(noArgs.output).toContain(id);
    }
  });

  it("exits non-zero with usage on an invalid argument", async () => {
    expect(await main(["--nope", "x"])).toBe(2);
  });

  it("exits non-zero when verify is given no path", async () => {
    expect(await main(["verify"])).toBe(2);
  });

  it("verifies a sealed capsule end to end through the real process boundary", () => {
    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/gatekeeper.ts", "--out", outDir],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    expect(run.status).toBe(0);
    const path = join(outDir, "capsule-" + /Investigation id\s+(\w+)/.exec(run.stdout)?.[1] + ".json");
    const capsule = JSON.parse(readFileSync(path, "utf8"));
    expect(capsule.executionMode).toBe("simulated");
    const verify = spawnSync(process.execPath, ["--import", "tsx", "scripts/gatekeeper.ts", "verify", path], {
      cwd: process.cwd(),
      encoding: "utf8"
    });
    expect(verify.status).toBe(0);
    expect(verify.stdout).toContain("Valid: yes");
  });
});
