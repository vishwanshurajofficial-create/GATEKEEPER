// Boundary validation for untrusted input: investigation requests and capsule parsing.
import {
  CAPSULE_SCHEMA_VERSION,
  MAX_REPETITIONS,
  MIN_REPETITIONS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_TEST_RUNNERS,
  type CommitIdentity,
  type ContainerReference,
  type ExecutionProfile,
  type InvestigationRequest,
  type ReplayCapsule
} from "./domain.js";

export class ValidationError extends Error {
  readonly issues: readonly string[];

  constructor(context: string, issues: readonly string[]) {
    super(`${context}: ${issues.join("; ")}`);
    this.name = "ValidationError";
    this.issues = issues;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(issues: string[], value: unknown, field: string): value is string {
  if (typeof value !== "string" || value.trim() === "") {
    issues.push(`${field} must be a non-empty string`);
    return false;
  }
  return true;
}

const SHA_PATTERN = /^[0-9a-f]{7,64}$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function assertCommitIdentity(value: unknown, field: string): CommitIdentity {
  const issues: string[] = [];
  if (!isRecord(value)) {
    throw new ValidationError(field, [`${field} must be an object`]);
  }
  nonEmptyString(issues, value.repository, `${field}.repository`);
  if (nonEmptyString(issues, value.sha, `${field}.sha`) && !SHA_PATTERN.test(value.sha.trim())) {
    issues.push(`${field}.sha must be a 7-64 character lowercase hex revision id`);
  }
  nonEmptyString(issues, value.ref, `${field}.ref`);
  if (issues.length > 0) {
    throw new ValidationError(field, issues);
  }
  return {
    repository: (value.repository as string).trim(),
    sha: (value.sha as string).trim(),
    ref: (value.ref as string).trim()
  };
}

export function assertContainerReference(value: unknown, field: string): ContainerReference {
  const issues: string[] = [];
  if (!isRecord(value)) {
    throw new ValidationError(field, [`${field} must be an object`]);
  }
  nonEmptyString(issues, value.reference, `${field}.reference`);
  if (nonEmptyString(issues, value.digest, `${field}.digest`) && !DIGEST_PATTERN.test(value.digest.trim())) {
    issues.push(`${field}.digest must be an immutable sha256: digest, not a tag`);
  }
  if (issues.length > 0) {
    throw new ValidationError(field, issues);
  }
  return {
    reference: (value.reference as string).trim(),
    digest: (value.digest as string).trim()
  };
}

export function assertExecutionProfile(value: unknown): ExecutionProfile {
  const issues: string[] = [];
  if (!isRecord(value)) {
    throw new ValidationError("profile", ["profile must be an object"]);
  }
  nonEmptyString(issues, value.profileId, "profile.profileId");
  if (!(SUPPORTED_LANGUAGES as readonly unknown[]).includes(value.language)) {
    issues.push(`profile.language must be one of ${SUPPORTED_LANGUAGES.join(", ")}`);
  }
  if (!(SUPPORTED_TEST_RUNNERS as readonly unknown[]).includes(value.testRunner)) {
    issues.push(`profile.testRunner must be one of ${SUPPORTED_TEST_RUNNERS.join(", ")}`);
  }
  if (!Array.isArray(value.argv) || value.argv.length === 0) {
    issues.push("profile.argv must be a non-empty array of arguments");
  } else if (!value.argv.every((arg) => typeof arg === "string" && arg.length > 0)) {
    issues.push("profile.argv entries must be non-empty strings");
  }
  const repetitions = value.repetitions;
  if (
    typeof repetitions !== "number" ||
    !Number.isInteger(repetitions) ||
    repetitions < MIN_REPETITIONS ||
    repetitions > MAX_REPETITIONS
  ) {
    issues.push(
      `profile.repetitions must be an integer between ${MIN_REPETITIONS} and ${MAX_REPETITIONS}: one pass and one failure cannot separate a regression from noise`
    );
  }
  if (typeof value.timeoutSeconds !== "number" || !Number.isFinite(value.timeoutSeconds) || value.timeoutSeconds <= 0) {
    issues.push("profile.timeoutSeconds must be a positive number");
  }
  let container: ContainerReference | null = null;
  if (value.container !== null && value.container !== undefined) {
    try {
      container = assertContainerReference(value.container, "profile.container");
    } catch (error) {
      if (error instanceof ValidationError) {
        issues.push(...error.issues);
      } else {
        throw error;
      }
    }
  }
  if (issues.length > 0) {
    throw new ValidationError("profile", issues);
  }
  return {
    profileId: (value.profileId as string).trim(),
    language: value.language as ExecutionProfile["language"],
    testRunner: value.testRunner as ExecutionProfile["testRunner"],
    argv: [...(value.argv as string[])],
    repetitions: repetitions as number,
    timeoutSeconds: value.timeoutSeconds as number,
    container
  };
}

export function assertInvestigationRequest(value: unknown): InvestigationRequest {
  if (!isRecord(value)) {
    throw new ValidationError("request", ["request must be an object"]);
  }
  const issues: string[] = [];
  nonEmptyString(issues, value.repository, "repository");
  nonEmptyString(issues, value.title, "title");
  const baseCommit = assertCommitIdentity(value.baseCommit, "baseCommit");
  const prCommit = assertCommitIdentity(value.prCommit, "prCommit");
  const profile = assertExecutionProfile(value.profile);
  if (baseCommit.repository !== prCommit.repository) {
    issues.push("baseCommit.repository and prCommit.repository must be the same repository");
  }
  if (baseCommit.repository !== (value.repository as string).trim() && issues.length === 0) {
    issues.push("repository must match the commit identities' repository");
  }
  if (baseCommit.sha === prCommit.sha) {
    issues.push("baseCommit.sha and prCommit.sha must differ: identical revisions cannot be compared");
  }
  if (issues.length > 0) {
    throw new ValidationError("request", issues);
  }
  return {
    repository: (value.repository as string).trim(),
    title: (value.title as string).trim(),
    baseCommit,
    prCommit,
    profile
  };
}

const REQUIRED_CAPSULE_KEYS = [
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
  "redactionPolicy",
  "integrity"
] as const;

/**
 * Shape check for a parsed capsule. Rejects unknown schema versions and missing sections.
 * Integrity and diagnosis are re-verified separately, because a well-shaped capsule can still lie.
 */
export function parseReplayCapsule(value: unknown): ReplayCapsule {
  if (!isRecord(value)) {
    throw new ValidationError("capsule", ["capsule must be a JSON object"]);
  }
  const missing = REQUIRED_CAPSULE_KEYS.filter((key) => !(key in value));
  if (missing.length > 0) {
    throw new ValidationError("capsule", [`missing required fields: ${missing.join(", ")}`]);
  }
  if (value.schemaVersion !== CAPSULE_SCHEMA_VERSION) {
    throw new ValidationError("capsule", [
      `unsupported schemaVersion ${JSON.stringify(value.schemaVersion)}; this build reads ${CAPSULE_SCHEMA_VERSION}`
    ]);
  }
  if (!isRecord(value.integrity)) {
    throw new ValidationError("capsule", ["integrity must be an object"]);
  }
  if (value.integrity.algorithm !== "sha256") {
    throw new ValidationError("capsule", [`unsupported integrity.algorithm ${JSON.stringify(value.integrity.algorithm)}`]);
  }
  if (typeof value.integrity.digest !== "string" || !SHA256_HEX_PATTERN.test(value.integrity.digest)) {
    throw new ValidationError("capsule", ["integrity.digest must be a 64 character lowercase hex sha256"]);
  }
  if (!isRecord(value.evidence) || !Array.isArray(value.evidence.runs)) {
    throw new ValidationError("capsule", ["evidence.runs must be an array"]);
  }
  if (!isRecord(value.diagnosis) || typeof value.diagnosis.classification !== "string") {
    throw new ValidationError("capsule", ["diagnosis.classification must be a string"]);
  }
  if (!isRecord(value.redactionPolicy)) {
    throw new ValidationError("capsule", ["redactionPolicy must be an object"]);
  }
  return value as unknown as ReplayCapsule;
}

export function assertIsoTimestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new ValidationError(field, [`${field} must be an ISO-8601 timestamp`]);
  }
  return value;
}

export function assertSha256Hex(value: unknown, field: string): string {
  if (typeof value !== "string" || !SHA256_HEX_PATTERN.test(value)) {
    throw new ValidationError(field, [`${field} must be a 64 character lowercase hex sha256`]);
  }
  return value;
}
