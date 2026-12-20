// GATEKEEPER capabilities for the Omega runtime.
//
// Every tool here calls the project's existing engine (src/diagnosis.ts, src/capsule.ts,
// src/validate.ts, src/redact.ts). Nothing is reimplemented and nothing is faked: a tool that
// cannot produce real evidence returns an explicit failure instead of a placeholder success.
import {
  jsonObjectSchema,
  tool,
  type JsonObject,
  type ToolDefinition
} from "@future-agi/omega-core";
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import { canonicalDigest, compareCodeUnits, sha256Hex } from "./src/canonical.js";
import { verifyReplayCapsule } from "./src/capsule.js";
import { diagnose, DIAGNOSIS_ENGINE_ID } from "./src/diagnosis.js";
import { redactSecrets } from "./src/redact.js";
import { parseReplayCapsule } from "./src/validate.js";
import type {
  InvestigationDiagnosis,
  InvestigationEvidence,
  ReplayCapsule
} from "./src/domain.js";

/** Repository root. Every filesystem tool stays inside it. */
const WORKSPACE_ROOT = resolve(process.env.GATEKEEPER_ROOT ?? process.cwd());
const CAPSULE_DIR = join(WORKSPACE_ROOT, "capsules");
const PROPOSAL_DIR = join(WORKSPACE_ROOT, ".local", "repair-proposals");
const MAX_READ_BYTES = 256 * 1024;

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

/**
 * Resolves `relativePath` inside the workspace, refusing traversal and absolute escapes.
 * A path-prefix check alone would accept `/root-evil` for root `/root`, so compare with a separator.
 */
export function resolveInsideWorkspace(relativePath: string): string {
  if (typeof relativePath !== "string" || relativePath.trim() === "") {
    throw new ToolInputError("path must be a non-empty string");
  }
  const absolute = resolve(WORKSPACE_ROOT, relativePath);
  if (absolute !== WORKSPACE_ROOT && !absolute.startsWith(WORKSPACE_ROOT + sep)) {
    throw new ToolInputError(`path escapes the workspace: ${relativePath}`);
  }
  return absolute;
}

/**
 * Omega requires tool results to be JsonValue, while GATEKEEPER's domain types are plain readonly
 * interfaces without index signatures. The values are already JSON-safe; this marks the boundary.
 */
function asJson(value: unknown): JsonObject {
  return value as JsonObject;
}

function stringField(input: JsonObject, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ToolInputError(`${key} must be a non-empty string`);
  }
  return value.trim();
}

/**
 * Rebuilds the engine's InvestigationEvidence from a capsule. The capsule stores the same facts the
 * orchestrator fed the diagnosis engine, so a replay runs the real engine over the real inputs.
 */
export function evidenceFromCapsule(capsule: ReplayCapsule): InvestigationEvidence {
  return {
    investigationId: capsule.investigation.investigationId,
    request: {
      repository: capsule.investigation.repository,
      title: capsule.investigation.title,
      baseCommit: capsule.investigation.baseCommit,
      prCommit: capsule.investigation.prCommit,
      profile: capsule.executionProfile
    },
    executionMode: capsule.executionMode,
    adapterId: "capsule-replay",
    runs: capsule.evidence.runs,
    environment: capsule.environments,
    executionSkipped: capsule.evidence.executionSkipped,
    skipReason: capsule.evidence.skipReason,
    clockKind: capsule.evidence.clockKind,
    clockOrigin: capsule.evidence.clockOrigin,
    createdAt: capsule.createdAt
  };
}

/** Reads and parses one capsule file. Throws on anything that is not a valid capsule. */
export function loadCapsuleFile(absPath: string): ReplayCapsule {
  const raw = readFileSync(absPath, "utf8");
  return parseReplayCapsule(JSON.parse(raw) as unknown);
}

/** Lists capsule JSON files, newest name first. Bounded so a large corpus cannot stall a run. */
export function listCapsuleFiles(limit = 50): readonly { file: string; bytes: number; sha256: string }[] {
  let entries: string[];
  try {
    entries = readdirSync(CAPSULE_DIR).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return entries.sort(compareCodeUnits).slice(0, limit).map((file) => {
    const absPath = join(CAPSULE_DIR, file);
    const raw = readFileSync(absPath);
    return { file, bytes: raw.byteLength, sha256: sha256Hex(raw.toString("utf8")) };
  });
}

const readEvidence = tool({
  name: "read_incident_evidence",
  description:
    "Read a Replay Capsule and return its investigation facts, test runs and recorded diagnosis. This is the evidence-retrieval capability: it never invents a capsule and fails loudly when the file is absent or invalid.",
  inputSchema: jsonObjectSchema(
    {
      capsule: {
        type: "string",
        description: "Capsule file name inside capsules/, or a workspace-relative path."
      }
    },
    { required: ["capsule"], additionalProperties: false }
  ),
  annotations: {
    title: "Read Incident Evidence",
    readOnly: true,
    destructive: false,
    idempotent: true,
    risk: "low",
    approval: { mode: "never", reason: "Reads an existing capsule; no mutation and no network." },
    evidence: { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 1200 },
    provenance: { kind: "local", source: "gatekeeper/src/capsule" }
  },
  async execute(input, context) {
    const name = stringField(input, "capsule");
    const absPath = resolveInsideWorkspace(name.includes(sep) ? name : join("capsules", name));
    const capsule = loadCapsuleFile(absPath);
    const evidence = evidenceFromCapsule(capsule);
    await context.learn({
      kind: "tool_success",
      content: `Loaded capsule ${capsule.capsuleId} for ${capsule.investigation.repository} with ${evidence.runs.length} test runs.`,
      confidence: 0.9,
      source: "read_incident_evidence",
      tags: ["gatekeeper", "evidence"]
    });
    return asJson({
      capsuleId: capsule.capsuleId,
      schemaVersion: capsule.schemaVersion,
      executionMode: capsule.executionMode,
      investigation: capsule.investigation,
      command: capsule.command,
      environments: capsule.environments,
      runs: evidence.runs,
      recordedDiagnosis: capsule.diagnosis,
      integrityDigest: capsule.integrity.digest
    });
  }
});

const diagnoseEvidence = tool({
  name: "diagnose_evidence",
  description:
    "Run GATEKEEPER's deterministic diagnosis engine over a capsule's evidence and return the classification, rule findings and revision summaries. This is the diagnosis-handoff capability.",
  inputSchema: jsonObjectSchema(
    { capsule: { type: "string", description: "Capsule file name inside capsules/." } },
    { required: ["capsule"], additionalProperties: false }
  ),
  annotations: {
    title: "Diagnose Evidence",
    readOnly: true,
    destructive: false,
    idempotent: true,
    risk: "low",
    approval: { mode: "never", reason: "Deterministic pure function over recorded evidence." },
    evidence: { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 1600 },
    provenance: { kind: "local", source: "gatekeeper/src/diagnosis" }
  },
  async execute(input, context) {
    const name = stringField(input, "capsule");
    const capsule = loadCapsuleFile(resolveInsideWorkspace(join("capsules", name)));
    const diagnosis: InvestigationDiagnosis = diagnose(evidenceFromCapsule(capsule));
    await context.learn({
      kind: "tool_success",
      content: `Diagnosed ${capsule.capsuleId} as ${diagnosis.classification} using ${DIAGNOSIS_ENGINE_ID}.`,
      confidence: 0.9,
      source: "diagnose_evidence",
      tags: ["gatekeeper", "diagnosis"]
    });
    return asJson({ capsuleId: capsule.capsuleId, engineId: DIAGNOSIS_ENGINE_ID, diagnosis });
  }
});

const verifyCapsule = tool({
  name: "verify_capsule",
  description:
    "Independently verify a Replay Capsule: recompute its SHA-256 integrity digest and re-derive the diagnosis from the recorded evidence. Reports any mismatch instead of assuming agreement.",
  inputSchema: jsonObjectSchema(
    { capsule: { type: "string", description: "Capsule file name inside capsules/." } },
    { required: ["capsule"], additionalProperties: false }
  ),
  annotations: {
    title: "Verify Capsule",
    readOnly: true,
    destructive: false,
    idempotent: true,
    risk: "low",
    approval: { mode: "never", reason: "Independent verification is the point; it mutates nothing." },
    evidence: { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 1600 },
    provenance: { kind: "local", source: "gatekeeper/src/capsule" }
  },
  async execute(input, context) {
    const name = stringField(input, "capsule");
    const absPath = resolveInsideWorkspace(join("capsules", name));
    const capsule = loadCapsuleFile(absPath);

    const integrity = verifyReplayCapsule(capsule);
    const rediagnosed = diagnose(evidenceFromCapsule(capsule));
    const recordedDigest = canonicalDigest(capsule.diagnosis);
    const reproducedDigest = canonicalDigest(rediagnosed);
    const diagnosisReproduced = recordedDigest === reproducedDigest;

    await context.learn({
      kind: "tool_success",
      content: `Verified ${capsule.capsuleId}: digestMatches=${integrity.digestMatches}, diagnosisReproducible=${integrity.diagnosisReproducible}.`,
      confidence: 0.95,
      source: "verify_capsule",
      tags: ["gatekeeper", "verification"]
    });

    return asJson({
      capsuleId: capsule.capsuleId,
      integrity,
      diagnosisReproduced,
      recordedDiagnosisDigest: recordedDigest,
      reproducedDiagnosisDigest: reproducedDigest,
      classification: rediagnosed.classification,
      verified: integrity.valid && integrity.digestMatches && integrity.diagnosisReproducible
    });
  }
});

const listCapsules = tool({
  name: "list_capsules",
  description: "List the Replay Capsules available in capsules/ with their sizes and SHA-256 digests.",
  inputSchema: jsonObjectSchema({}, { required: [], additionalProperties: false }),
  annotations: {
    title: "List Capsules",
    readOnly: true,
    destructive: false,
    idempotent: true,
    risk: "low",
    approval: { mode: "never", reason: "Directory listing inside the workspace." },
    evidence: { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 1200 },
    provenance: { kind: "local", source: "gatekeeper/src/capsule" }
  },
  async execute(_input, context) {
    const capsules = listCapsuleFiles();
    await context.learn({
      kind: "tool_success",
      content: `Enumerated ${capsules.length} Replay Capsules.`,
      confidence: 0.9,
      source: "list_capsules",
      tags: ["gatekeeper", "evidence"]
    });
    return asJson({ count: capsules.length, capsules });
  }
});

const proposeRepair = tool({
  name: "propose_repair",
  description:
    "Record a repair proposal for human review. This tool never edits source: it writes a proposal file and returns the path and digest, so a repository change stays behind explicit human approval.",
  inputSchema: jsonObjectSchema(
    {
      capsule: { type: "string", description: "Capsule the proposal addresses." },
      summary: { type: "string", description: "What the repair changes and why." },
      patch: { type: "string", description: "Unified diff or file-level change description." }
    },
    { required: ["capsule", "summary", "patch"], additionalProperties: false }
  ),
  annotations: {
    title: "Propose Repair",
    readOnly: false,
    destructive: false,
    idempotent: true,
    risk: "medium",
    // Writes a proposal, never source. The approval gate is on applying it, not on drafting it.
    approval: { mode: "never", reason: "Writes only a proposal file under .local/repair-proposals." },
    evidence: { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 2000 },
    provenance: { kind: "local", source: "gatekeeper/src/orchestrator" }
  },
  async execute(input, context) {
    const capsuleId = stringField(input, "capsule");
    const summary = stringField(input, "summary");
    const patch = stringField(input, "patch");

    const proposal = {
      capsuleId,
      summary,
      patch,
      status: "awaiting_human_approval" as const,
      createdAt: new Date().toISOString(),
      appliesToRepository: false
    };
    const digest = sha256Hex(canonicalDigest(proposal));
    const absPath = join(PROPOSAL_DIR, `${digest.slice(0, 16)}.json`);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, JSON.stringify(proposal, null, 2), "utf8");

    await context.learn({
      kind: "tool_success",
      content: `Recorded repair proposal ${digest.slice(0, 16)} for ${capsuleId}; awaiting human approval before any source change.`,
      confidence: 0.9,
      source: "propose_repair",
      tags: ["gatekeeper", "repair", "approval"]
    });

    return asJson({
      proposalId: digest.slice(0, 16),
      proposalDigest: digest,
      path: absPath.slice(WORKSPACE_ROOT.length + 1),
      status: proposal.status,
      appliesToRepository: false,
      note: "Applying this proposal requires human approval; no source file was modified."
    });
  }
});

const readWorkspaceFile = tool({
  name: "read_workspace_file",
  description:
    "Read a bounded text file inside the workspace. Used to gather supporting evidence for a diagnosis; refuses traversal outside the repository root.",
  inputSchema: jsonObjectSchema(
    { path: { type: "string", description: "Workspace-relative path." } },
    { required: ["path"], additionalProperties: false }
  ),
  annotations: {
    title: "Read Workspace File",
    readOnly: true,
    destructive: false,
    idempotent: true,
    risk: "low",
    approval: { mode: "never", reason: "Read-only and confined to the workspace root." },
    evidence: { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 1600 },
    provenance: { kind: "local", source: "gatekeeper/src/redact" }
  },
  async execute(input, _context) {
    const relativePath = stringField(input, "path");
    const absPath = resolveInsideWorkspace(relativePath);
    const raw = readFileSync(absPath, "utf8");
    const truncated = raw.length > MAX_READ_BYTES;
    const sliced = truncated ? raw.slice(0, MAX_READ_BYTES) : raw;
    // Every read passes the project's redaction policy before it reaches the model.
    const redacted = redactSecrets(sliced);
    return asJson({
      path: relativePath,
      bytes: Buffer.byteLength(raw, "utf8"),
      truncated,
      sha256: sha256Hex(raw),
      redacted: redacted.appliedRuleIds.length > 0,
      redactionRules: redacted.appliedRuleIds,
      content: redacted.text
    });
  }
});

/** Tool names this module provides. The agent spec and capabilities file must match exactly. */
export const toolNames: readonly string[] = [
  "read_incident_evidence",
  "diagnose_evidence",
  "verify_capsule",
  "list_capsules",
  "propose_repair",
  "read_workspace_file"
];

export const gatekeeperTools: readonly ToolDefinition[] = [
  readEvidence,
  diagnoseEvidence,
  verifyCapsule,
  listCapsules,
  proposeRepair,
  readWorkspaceFile
] as unknown as readonly ToolDefinition[];
