// Replay Capsule: deterministic serialization, SHA-256 integrity, independent verification.
import {
  CAPSULE_COVERED_FIELDS,
  CAPSULE_SCHEMA_VERSION,
  type InvestigationDiagnosis,
  type InvestigationEvidence,
  type ReplayCapsule
} from "./domain.js";
import { CANONICAL_JSON_ID, canonicalDigest, canonicalize, compareCodeUnits } from "./canonical.js";
import { REDACTION_POLICY } from "./redact.js";
import { parseReplayCapsule } from "./validate.js";
import { diagnose } from "./diagnosis.js";

function capsuleBody(capsule: Omit<ReplayCapsule, "integrity">): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const field of CAPSULE_COVERED_FIELDS) {
    body[field] = (capsule as unknown as Record<string, unknown>)[field];
  }
  return body;
}

export function buildReplayCapsule(
  evidence: InvestigationEvidence,
  diagnosis: InvestigationDiagnosis
): ReplayCapsule {
  const body: Omit<ReplayCapsule, "integrity"> = {
    schemaVersion: CAPSULE_SCHEMA_VERSION,
    capsuleId: `capsule-${evidence.investigationId}`,
    createdAt: evidence.createdAt,
    executionMode: evidence.executionMode,
    investigation: {
      investigationId: evidence.investigationId,
      repository: evidence.request.repository,
      title: evidence.request.title,
      baseCommit: evidence.request.baseCommit,
      prCommit: evidence.request.prCommit
    },
    executionProfile: evidence.request.profile,
    environments: evidence.environment,
    command: {
      argv: [...evidence.request.profile.argv],
      repetitions: evidence.request.profile.repetitions
    },
    evidence: {
      runs: evidence.runs,
      executionSkipped: evidence.executionSkipped,
      skipReason: evidence.skipReason,
      clockKind: evidence.clockKind,
      clockOrigin: evidence.clockOrigin
    },
    diagnosis,
    redactionPolicy: REDACTION_POLICY
  };
  return {
    ...body,
    integrity: {
      algorithm: "sha256",
      canonicalization: CANONICAL_JSON_ID,
      coveredFields: [...CAPSULE_COVERED_FIELDS],
      digest: canonicalDigest(capsuleBody(body))
    }
  };
}

/** Deterministic file contents for a capsule. */
export function serializeCapsule(capsule: ReplayCapsule): string {
  return `${JSON.stringify(JSON.parse(canonicalize(capsule)), null, 2)}\n`;
}

export interface CapsuleVerification {
  readonly valid: boolean;
  readonly digestMatches: boolean;
  readonly diagnosisReproducible: boolean;
  readonly recomputedDigest: string;
  readonly issues: readonly string[];
}

/** Recomputes the digest over the covered fields and re-runs the classifier over the stored evidence. */
export function verifyReplayCapsule(raw: unknown): CapsuleVerification {
  const issues: string[] = [];
  let capsule: ReplayCapsule;
  try {
    capsule = parseReplayCapsule(raw);
  } catch (error) {
    return {
      valid: false,
      digestMatches: false,
      diagnosisReproducible: false,
      recomputedDigest: "",
      issues: [error instanceof Error ? error.message : String(error)]
    };
  }
  const { integrity, ...rest } = capsule;
  const recomputedDigest = canonicalDigest(capsuleBody(rest));
  const digestMatches = recomputedDigest === integrity.digest;
  if (!digestMatches) {
    issues.push(
      `integrity digest mismatch: stored ${integrity.digest}, recomputed ${recomputedDigest}. The capsule was modified or corrupted after it was sealed.`
    );
  }
  const declared = [...integrity.coveredFields].sort(compareCodeUnits).join(",");
  const expected = [...CAPSULE_COVERED_FIELDS].sort(compareCodeUnits).join(",");
  if (declared !== expected) {
    issues.push(`integrity.coveredFields does not match this build's covered fields (${expected})`);
  }
  if (integrity.canonicalization !== CANONICAL_JSON_ID) {
    issues.push(`integrity.canonicalization must be ${CANONICAL_JSON_ID}`);
  }

  const reconstructed: InvestigationEvidence = {
    investigationId: capsule.investigation.investigationId,
    request: {
      repository: capsule.investigation.repository,
      title: capsule.investigation.title,
      baseCommit: capsule.investigation.baseCommit,
      prCommit: capsule.investigation.prCommit,
      profile: capsule.executionProfile
    },
    executionMode: capsule.executionMode,
    adapterId: "reconstructed",
    runs: capsule.evidence.runs,
    environment: capsule.environments,
    executionSkipped: capsule.evidence.executionSkipped,
    skipReason: capsule.evidence.skipReason,
    clockKind: capsule.evidence.clockKind,
    clockOrigin: capsule.evidence.clockOrigin,
    createdAt: capsule.createdAt
  };
  let diagnosisReproducible = false;
  try {
    const rederived = diagnose(reconstructed);
    diagnosisReproducible = canonicalize(rederived) === canonicalize(capsule.diagnosis);
    if (!diagnosisReproducible) {
      issues.push(
        `stored diagnosis (${capsule.diagnosis.classification}) does not match the classification these rules derive from the stored evidence (${rederived.classification})`
      );
    }
  } catch (error) {
    issues.push(`could not re-derive the diagnosis: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    valid: issues.length === 0,
    digestMatches,
    diagnosisReproducible,
    recomputedDigest,
    issues
  };
}
