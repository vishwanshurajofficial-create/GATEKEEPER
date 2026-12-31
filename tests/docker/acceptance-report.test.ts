import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reportMode, escapeTableCell } from "../../scripts/docker-acceptance.js";

/**
 * `reportMode` assembles the acceptance verdict from capsules already on disk. It is the only code
 * path that turns evidence into a PASS/FAIL claim, so it is run here against the real corpus with
 * stdout captured. No container is started and no image is built.
 *
 * `reportMode` calls `fail()` (which exits the process) when no real capsule exists. That branch is
 * deliberately not exercised in-process: exiting would tear down the test runner.
 */

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function captureStdout(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  return lines;
}

describe("reportMode", () => {
  it("reports on the real capsule corpus and names the verified checks", async () => {
    const lines = captureStdout();
    const code = await reportMode(join(process.cwd(), "capsules"));

    const text = lines.join("\n");
    expect(text).toContain("GATEKEEPER");
    expect(text).toContain("Evidence source: Replay Capsules");
    // Every verdict line must be an explicit PASS/FAIL, never a blank.
    const checks = lines.filter((line) => line.startsWith("- PASS") || line.startsWith("- FAIL"));
    expect(checks.length).toBeGreaterThan(0);
    expect(text).toContain("RESULT:");
    expect([0, 1]).toContain(code);
  });

  it("prints one table row per recorded run", async () => {
    const lines = captureStdout();
    await reportMode(join(process.cwd(), "capsules"));
    const rows = lines.filter((line) => /^\| [a-z0-9-]+ \| (base|pr) \|/.test(line));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.split("|").length).toBeGreaterThanOrEqual(9);
    }
  });
});

describe("escapeTableCell", () => {
  it("escapes a pipe so it cannot add a table column", () => {
    expect(escapeTableCell("a|b")).toBe("a\\|b");
  });

  it("escapes a backslash before escaping pipes", () => {
    expect(escapeTableCell("a\\b")).toBe("a\\\\b");
  });

  it("escapes an escaped pipe without creating an extra column", () => {
    expect(escapeTableCell("a\\|b")).toBe("a\\\\\\|b");
  });

  it("collapses newlines into spaces so rows cannot be split", () => {
    expect(escapeTableCell("a\nb")).toBe("a b");
  });

  it("collapses carriage-return line feeds into spaces", () => {
    expect(escapeTableCell("a\r\nb")).toBe("a b");
  });

  it("collapses a lone carriage return into a space", () => {
    expect(escapeTableCell("a\rb")).toBe("a b");
  });

  it("leaves a safe cell unchanged", () => {
    expect(escapeTableCell("normal summary text")).toBe("normal summary text");
  });

  it("combines all malicious characters into one inert cell", () => {
    const malicious = `a|b\\c\\|d\ne\r\nf\rg`;
    const escaped = escapeTableCell(malicious);
    // After backslash escaping, the only pipe characters are the ones we escaped;
    // no unescaped pipe or newline may remain to restructure the table.
    expect(escaped).not.toMatch(/\n|\r|(?<!\\)\|/);
    expect(escaped.split("\n")).toHaveLength(1);
    expect(escaped.split("\r")).toHaveLength(1);
  });
});
