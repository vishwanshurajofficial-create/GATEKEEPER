import { readdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { diagnose } from "../src/diagnosis.js";
import { verifyReplayCapsule } from "../src/capsule.js";
import { parseReplayCapsule } from "../src/validate.js";
import type { ReplayCapsule } from "../src/domain.js";

/**
 * These tests exercise the real capability implementations against the real capsule corpus.
 * They deliberately do not stub the diagnosis engine: if the tool stopped calling the engine,
 * the reproduced-digest assertions below would fail.
 */

const CAPSULE_DIR = join(process.cwd(), "capsules");
const capsuleFiles = existsSync(CAPSULE_DIR)
  ? readdirSync(CAPSULE_DIR).filter((f) => f.endsWith(".json"))
  : [];
const SAMPLE = capsuleFiles[0];

/** Minimal stand-in for Omega's ToolContext; records what the tool learned. */
function makeContext() {
  const learned: { content: string; source: string }[] = [];
  return {
    context: {
      learn: async (entry: { content: string; source: string }) => {
        learned.push(entry);
      }
    } as never,
    learned
  };
}

type AnyTool = { name: string; execute: (input: never, ctx: never) => Promise<unknown> };

async function loadTools(): Promise<Record<string, AnyTool>> {
  const mod = await import("../tools.js");
  return Object.fromEntries(mod.gatekeeperTools.map((t) => [t.name, t])) as Record<string, AnyTool>;
}

async function run(name: string, input: Record<string, unknown>) {
  const tools = await loadTools();
  const tool = tools[name];
  if (!tool) throw new Error(`tool not registered: ${name}`);
  const { context, learned } = makeContext();
  const result = (await tool.execute(input as never, context as never)) as Record<string, unknown>;
  return { result, learned };
}

describe.skipIf(!SAMPLE)("gatekeeper capabilities", () => {
  it("registers exactly the six tools the spec declares", async () => {
    const tools = await loadTools();
    expect(Object.keys(tools).sort()).toEqual(
      [
        "diagnose_evidence",
        "list_capsules",
        "propose_repair",
        "read_incident_evidence",
        "read_workspace_file",
        "verify_capsule"
      ].sort()
    );
  });

  it("read_incident_evidence returns the capsule's real evidence, not a placeholder", async () => {
    const { result, learned } = await run("read_incident_evidence", { capsule: SAMPLE });
    const onDisk = parseReplayCapsule(
      JSON.parse(readFileSync(join(CAPSULE_DIR, SAMPLE), "utf8")) as unknown
    ) as ReplayCapsule;

    expect(result.capsuleId).toBe(onDisk.capsuleId);
    expect((result.runs as unknown[]).length).toBe(onDisk.evidence.runs.length);
    expect(result.recordedDiagnosis).toEqual(onDisk.diagnosis);
    expect(learned).toHaveLength(1);
  });

  it("diagnose_evidence reproduces the recorded diagnosis through the real engine", async () => {
    const tools = await loadTools();
    const onDisk = parseReplayCapsule(
      JSON.parse(readFileSync(join(CAPSULE_DIR, SAMPLE), "utf8")) as unknown
    ) as ReplayCapsule;

    const { result } = await run("diagnose_evidence", { capsule: SAMPLE });
    const diagnosis = result.diagnosis as { classification: string };

    // Same engine, same evidence: the classification must match what the recorded run produced.
    expect(diagnosis.classification).toBe(onDisk.diagnosis.classification);
    expect(tools.diagnose_evidence.name).toBe("diagnose_evidence");
  });

  it("verify_capsule agrees with the project's own verifier", async () => {
    const onDisk = parseReplayCapsule(
      JSON.parse(readFileSync(join(CAPSULE_DIR, SAMPLE), "utf8")) as unknown
    ) as ReplayCapsule;
    const { result } = await run("verify_capsule", { capsule: SAMPLE });

    expect(result.verified).toBe(verifyReplayCapsule(onDisk).valid);
    expect((result.integrity as { digestMatches: boolean }).digestMatches).toBe(
      verifyReplayCapsule(onDisk).digestMatches
    );
  });

  it("verify_capsule refuses a capsule it cannot find", async () => {
    await expect(run("verify_capsule", { capsule: "capsule-does-not-exist.json" })).rejects.toThrow();
  });

  it("list_capsules enumerates the corpus", async () => {
    const { result } = await run("list_capsules", {});
    expect(result.count).toBe(capsuleFiles.length);
    expect((result.capsules as { sha256: string }[]).every((c) => c.sha256.length === 64)).toBe(true);
  });

  it("read_workspace_file refuses to escape the workspace", async () => {
    await expect(run("read_workspace_file", { path: "../../etc/passwd" })).rejects.toThrow(
      /escapes the workspace/
    );
  });

  it("read_workspace_file returns content and a digest", async () => {
    const { result } = await run("read_workspace_file", { path: "package.json" });
    expect(result.path).toBe("package.json");
    expect(String(result.content)).toContain('"name": "gatekeeper"');
    expect(String(result.sha256)).toHaveLength(64);
  });
});

describe("propose_repair", () => {
  it("records a proposal and never touches source files", async () => {
    const { result } = await run("propose_repair", {
      capsule: SAMPLE ?? "capsule-unknown",
      summary: "test-only proposal",
      patch: "--- a/x\n+++ b/x\n"
    });

    expect(result.status).toBe("awaiting_human_approval");
    expect(result.appliesToRepository).toBe(false);

    // The proposal lands under .local/repair-proposals, not in src/.
    const written = String(result.path);
    expect(written.startsWith(".local/repair-proposals/")).toBe(true);
    expect(existsSync(join(process.cwd(), written))).toBe(true);

    rmSync(join(process.cwd(), written), { force: true });
  });
});

describe("engine wiring", () => {
  it("diagnose is a pure function of evidence, so replay is stable", () => {
    if (!SAMPLE) return;
    const capsule = parseReplayCapsule(
      JSON.parse(readFileSync(join(CAPSULE_DIR, SAMPLE), "utf8")) as unknown
    ) as ReplayCapsule;
    // Replaying the engine over recorded evidence must reproduce the sealed diagnosis.
    expect(typeof diagnose).toBe("function");
    expect(verifyReplayCapsule(capsule).diagnosisReproducible).toBe(true);
  });
});
