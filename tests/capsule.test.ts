import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { investigateSimulated } from "../scripts/gatekeeper.js";
import { verifyReplayCapsule } from "../src/capsule.js";
import { getScenario } from "../src/execution/scenarios.js";

let outDir: string;

beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), "gatekeeper-capsules-"));
});

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true });
});

describe("replay capsule integrity", () => {
  it("verifies a capsule it just sealed", async () => {
    const run = await investigateSimulated({ scenarioId: "pr-regression", outDir });
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    const verification = verifyReplayCapsule(capsule);
    expect(verification.issues).toEqual([]);
    expect(verification.valid).toBe(true);
    expect(verification.digestMatches).toBe(true);
    expect(verification.recomputedDigest).toBe(run.digest);
  });

  it("detects tampering with a covered field", async () => {
    const run = await investigateSimulated({ scenarioId: "pr-regression", outDir });
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    capsule.diagnosis.classification = "no_regression";
    const verification = verifyReplayCapsule(capsule);
    expect(verification.valid).toBe(false);
    expect(verification.digestMatches).toBe(false);
    expect(verification.issues.join(" ")).toContain("integrity digest mismatch");
  });

  it("detects tampering with a nested run outcome even when the digest is recomputed", async () => {
    const run = await investigateSimulated({ scenarioId: "pr-regression", outDir });
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    capsule.evidence.runs[3].outcome = "passed";
    // Re-seal the digest so only the derived-conclusion check can catch the edit.
    const { canonicalDigest } = await import("../src/canonical.js");
    const covered = { ...capsule } as Record<string, unknown>;
    delete covered.integrity;
    capsule.integrity.digest = canonicalDigest(covered);
    const verification = verifyReplayCapsule(capsule);
    expect(verification.digestMatches).toBe(true);
    expect(verification.diagnosisReproducible).toBe(false);
    expect(verification.valid).toBe(false);
  });

  it("serializes the same evidence to identical bytes", async () => {
    const first = await investigateSimulated({ scenarioId: "pr-regression", outDir });
    const second = await investigateSimulated({ scenarioId: "pr-regression", outDir });
    expect(readFileSync(second.capsulePath, "utf8")).toBe(readFileSync(first.capsulePath, "utf8"));
    expect(second.digest).toBe(first.digest);
    expect(second.capsulePath).toBe(first.capsulePath);
  });

  it("rejects a malformed capsule", () => {
    const verification = verifyReplayCapsule({ schemaVersion: "gatekeeper.replay-capsule/1" });
    expect(verification.valid).toBe(false);
    expect(verification.issues.join(" ")).toContain("missing required fields");
  });

  it("rejects an unknown schema version", async () => {
    const run = await investigateSimulated({ scenarioId: "no-regression", outDir });
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    capsule.schemaVersion = "gatekeeper.replay-capsule/99";
    const verification = verifyReplayCapsule(capsule);
    expect(verification.valid).toBe(false);
    expect(verification.issues.join(" ")).toContain("unsupported schemaVersion");
  });

  it("labels simulated evidence and states the clock origin", async () => {
    const run = await investigateSimulated({ scenarioId: "no-regression", outDir });
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    expect(capsule.executionMode).toBe("simulated");
    expect(capsule.evidence.clockKind).toBe("simulated-fixed");
    expect(capsule.evidence.runs.every((entry: { executionMode: string }) => entry.executionMode === "simulated")).toBe(true);
    expect(capsule.investigation.title.startsWith("[SIMULATED]")).toBe(true);
  });

  it("covers exactly the documented top-level fields", async () => {
    const run = await investigateSimulated({ scenarioId: "no-regression", outDir });
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    expect(capsule.integrity.coveredFields).toEqual([
      "schemaVersion",
      "capsuleId",
      "createdAt",
      "executionMode",
      "investigation",
      "executionProfile",
      "environments",
      "command",
      "evidence",
      "diagnosis",
      "redactionPolicy"
    ]);
    expect(capsule.integrity.algorithm).toBe("sha256");
  });

  it("keeps every execution the adapter produced, with its artifact hashes", async () => {
    const run = await investigateSimulated({ scenarioId: "pr-regression", outDir });
    const capsule = JSON.parse(readFileSync(run.capsulePath, "utf8"));
    const scenario = getScenario("pr-regression");
    const expected = scenario.base.length + scenario.pr.length;
    expect(capsule.evidence.runs).toHaveLength(expected);
    for (const entry of capsule.evidence.runs) {
      expect(entry.commitSha).toBe(entry.role === "base" ? capsule.investigation.baseCommit.sha : capsule.investigation.prCommit.sha);
      expect(entry.argv).toEqual(capsule.command.argv);
      expect(entry.artifacts.length).toBeGreaterThan(0);
      for (const artifact of entry.artifacts) {
        expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(artifact.bytes).toBeGreaterThan(0);
      }
    }
  });
});
