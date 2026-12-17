// GATEKEEPER domain model. Pure types and constants: no I/O, no Omega imports.

export const CAPSULE_SCHEMA_VERSION = "gatekeeper.replay-capsule/1" as const;
export type CapsuleSchemaVersion = typeof CAPSULE_SCHEMA_VERSION;

export const EXECUTION_MODES = ["simulated", "real"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const TEST_RUN_OUTCOMES = ["passed", "failed", "incomplete", "error"] as const;
export type TestRunOutcome = (typeof TEST_RUN_OUTCOMES)[number];

export const REVISION_ROLES = ["base", "pr"] as const;
export type RevisionRole = (typeof REVISION_ROLES)[number];

export const CLASSIFICATIONS = [
  "pr_regression",
  "preexisting_failure",
  "intermittent",
  "environment_mismatch",
  "inconclusive",
  "no_regression"
] as const;
export type DiagnosisClassification = (typeof CLASSIFICATIONS)[number];

export const SUPPORTED_LANGUAGES = ["typescript"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const SUPPORTED_TEST_RUNNERS = ["vitest"] as const;
export type SupportedTestRunner = (typeof SUPPORTED_TEST_RUNNERS)[number];

/** Hard bounds on a comparison run. Fewer than two repetitions cannot separate a regression from noise. */
export const MIN_REPETITIONS = 2;
export const MAX_REPETITIONS = 10;

export interface CommitIdentity {
  readonly repository: string;
  readonly sha: string;
  readonly ref: string;
}

export interface ContainerReference {
  readonly reference: string;
  /** Immutable digest. A tag alone is not a reproducible environment. */
  readonly digest: string;
}

export interface ExecutionEnvironment {
  readonly os: string;
  readonly arch: string;
  readonly runtime: string;
  readonly ciProvider: string | null;
  readonly container: ContainerReference | null;
}

export interface ExecutionProfile {
  readonly profileId: string;
  readonly language: SupportedLanguage;
  readonly testRunner: SupportedTestRunner;
  /** Exact argv, no shell string, so both revisions run byte-identical commands. */
  readonly argv: readonly string[];
  readonly repetitions: number;
  readonly timeoutSeconds: number;
  readonly container: ContainerReference | null;
}

export interface InvestigationRequest {
  readonly repository: string;
  readonly title: string;
  readonly baseCommit: CommitIdentity;
  readonly prCommit: CommitIdentity;
  readonly profile: ExecutionProfile;
}

/** A failure normalized into a stable identity. Two runs with the same failure share `id`. */
export interface FailureSignature {
  readonly id: string;
  readonly testId: string;
  readonly errorType: string | null;
  readonly message: string;
}

/** The unnormalized failure as reported by an adapter, before redaction and hashing. */
export interface RawFailure {
  readonly testId: string;
  readonly errorType: string | null;
  readonly message: string;
}

export interface EvidenceArtifact {
  readonly artifactId: string;
  readonly kind: "test-log" | "failure-signature-set" | "environment";
  readonly sha256: string;
  readonly bytes: number;
  /** Redacted inline content. `sha256` covers exactly this string. */
  readonly content: string;
}

export interface TestRun {
  readonly runId: string;
  readonly role: RevisionRole;
  readonly commitSha: string;
  readonly repetition: number;
  readonly profileId: string;
  readonly argv: readonly string[];
  readonly environment: ExecutionEnvironment;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly outcome: TestRunOutcome;
  readonly failureSignatures: readonly FailureSignature[];
  readonly artifacts: readonly EvidenceArtifact[];
  readonly executionMode: ExecutionMode;
}

export interface EnvironmentComparison {
  readonly equivalent: boolean;
  readonly differences: readonly string[];
}

export interface InvestigationEvidence {
  readonly investigationId: string;
  readonly request: InvestigationRequest;
  readonly executionMode: ExecutionMode;
  readonly adapterId: string;
  readonly runs: readonly TestRun[];
  readonly environment: {
    readonly base: ExecutionEnvironment;
    readonly pr: ExecutionEnvironment;
    readonly comparison: EnvironmentComparison;
  };
  readonly executionSkipped: boolean;
  readonly skipReason: string | null;
  readonly clockKind: "system" | "simulated-fixed";
  readonly clockOrigin: string;
  readonly createdAt: string;
}

/** Facts derived directly from runs, before classification. */
export interface RevisionSummary {
  readonly role: RevisionRole;
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly incomplete: number;
  readonly errors: number;
  readonly complete: boolean;
  /** Signature ids observed in failed runs, sorted. */
  readonly failureSignatureIds: readonly string[];
  /** Distinct signature-sets across failed runs, sorted; length > 1 means unstable failures. */
  readonly distinctFailureSets: readonly string[];
}

export interface DiagnosisRuleFinding {
  readonly rule: string;
  readonly verdict: "satisfied" | "not_satisfied" | "not_applicable";
  readonly detail: string;
}

export interface InvestigationDiagnosis {
  readonly classification: DiagnosisClassification;
  readonly summary: string;
  readonly base: RevisionSummary;
  readonly pr: RevisionSummary;
  readonly rules: readonly DiagnosisRuleFinding[];
  readonly uncertainties: readonly string[];
}

export interface RedactionPolicy {
  readonly id: string;
  readonly patterns: readonly string[];
  readonly note: string;
}

export interface ReplayCapsule {
  readonly schemaVersion: CapsuleSchemaVersion;
  readonly capsuleId: string;
  readonly createdAt: string;
  readonly executionMode: ExecutionMode;
  readonly investigation: {
    readonly investigationId: string;
    readonly repository: string;
    readonly title: string;
    readonly baseCommit: CommitIdentity;
    readonly prCommit: CommitIdentity;
  };
  readonly executionProfile: ExecutionProfile;
  readonly environments: {
    readonly base: ExecutionEnvironment;
    readonly pr: ExecutionEnvironment;
    readonly comparison: EnvironmentComparison;
  };
  readonly command: {
    readonly argv: readonly string[];
    readonly repetitions: number;
  };
  readonly evidence: {
    readonly runs: readonly TestRun[];
    readonly executionSkipped: boolean;
    readonly skipReason: string | null;
    readonly clockKind: "system" | "simulated-fixed";
    readonly clockOrigin: string;
  };
  readonly diagnosis: InvestigationDiagnosis;
  readonly redactionPolicy: RedactionPolicy;
  readonly integrity: {
    readonly algorithm: "sha256";
    readonly canonicalization: "gatekeeper.canonical-json/v1";
    readonly coveredFields: readonly string[];
    readonly digest: string;
  };
}

/** Top-level capsule fields the integrity digest covers, in a fixed order. */
export const CAPSULE_COVERED_FIELDS = [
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
] as const;

export interface Clock {
  readonly kind: "system" | "simulated-fixed";
  readonly origin: string;
  /** ISO-8601 timestamp for a millisecond offset from the clock origin. */
  at(offsetMs: number): string;
}

export const systemClock: Clock = {
  kind: "system",
  origin: "1970-01-01T00:00:00.000Z",
  at: () => new Date().toISOString()
};

/** Fixed clock: identical evidence must produce an identical capsule. */
export function fixedClock(origin: string): Clock {
  const base = Date.parse(origin);
  if (Number.isNaN(base)) {
    throw new Error(`fixedClock origin is not a valid timestamp: ${origin}`);
  }
  return {
    kind: "simulated-fixed",
    origin,
    at: (offsetMs) => new Date(base + offsetMs).toISOString()
  };
}

export function isRevisionRole(value: unknown): value is RevisionRole {
  return typeof value === "string" && (REVISION_ROLES as readonly string[]).includes(value);
}

export function isExecutionMode(value: unknown): value is ExecutionMode {
  return typeof value === "string" && (EXECUTION_MODES as readonly string[]).includes(value);
}
