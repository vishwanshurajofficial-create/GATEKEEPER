// Normalized GitHub Actions domain. Pure types and validation: no I/O, no transport.

export const INCIDENT_SCHEMA_VERSION = "gatekeeper.github-incident/1" as const;

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;

export interface RepositoryIdentity {
  readonly owner: string;
  readonly name: string;
  /** Canonical "github.com/owner/name", the form the domain model already uses for repositories. */
  readonly id: string;
}

export class RepositoryIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepositoryIdentityError";
  }
}

/** Accepts "owner/name" or "github.com/owner/name" and rejects anything that is not exactly that. */
export function parseRepositoryIdentity(value: string): RepositoryIdentity {
  const trimmed = value.trim();
  if (trimmed === "") {
    throw new RepositoryIdentityError("repository identity is empty");
  }
  const withoutHost = trimmed.replace(/^https:\/\//i, "").replace(/^github\.com\//i, "");
  const parts = withoutHost.split("/");
  if (parts.length !== 2) {
    throw new RepositoryIdentityError(`repository identity must be 'owner/name': ${value}`);
  }
  const [owner, name] = parts as [string, string];
  if (!OWNER_PATTERN.test(owner)) {
    throw new RepositoryIdentityError(`invalid GitHub owner: ${owner}`);
  }
  if (!NAME_PATTERN.test(name) || name === "." || name === "..") {
    throw new RepositoryIdentityError(`invalid GitHub repository name: ${name}`);
  }
  return { owner, name, id: `github.com/${owner}/${name}` };
}

export function isFullSha(value: unknown): value is string {
  return typeof value === "string" && FULL_SHA_PATTERN.test(value);
}

export interface WorkflowRunIdentity {
  readonly runId: number;
  readonly workflowId: number;
  readonly attempt: number;
  readonly workflowName: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly headSha: string;
  readonly headBranch: string;
  readonly htmlUrl: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** PR numbers the API associated with this run. Empty is meaningful, not "unknown". */
  readonly pullRequestNumbers: readonly number[];
}

export interface PullRequestMetadata {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly merged: boolean;
  readonly baseSha: string;
  readonly headSha: string;
  readonly baseRef: string;
  readonly headRef: string;
  readonly htmlUrl: string;
}

export interface WorkflowJobSummary {
  readonly jobId: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export const LOG_OUTCOMES = ["retrieved", "truncated", "missing", "access_denied", "unavailable"] as const;
/**
 * `missing` = the API has no log for this job. `truncated` = we kept a prefix.
 * `access_denied` = the credential may not read the log. `unavailable` = transport or server failure.
 */
export type LogOutcome = (typeof LOG_OUTCOMES)[number];

export interface JobLogArtifact {
  readonly jobId: number;
  readonly outcome: LogOutcome;
  readonly bytes: number;
  readonly lineCount: number;
  /** Redacted log content. `sha256` covers exactly this string. */
  readonly content: string;
  readonly sha256: string | null;
  readonly detail: string | null;
}

export interface GitHubIncident {
  readonly schemaVersion: typeof INCIDENT_SCHEMA_VERSION;
  readonly source: "live" | "fixture";
  readonly apiBase: string;
  readonly retrievedAt: string;
  readonly repository: RepositoryIdentity;
  readonly run: WorkflowRunIdentity;
  readonly pullRequest: PullRequestMetadata;
  readonly jobs: readonly WorkflowJobSummary[];
  readonly failedJobIds: readonly number[];
  readonly logs: readonly JobLogArtifact[];
}

export interface IncidentIssue {
  readonly code: string;
  readonly detail: string;
}

export interface EligibilityCheck {
  readonly check: string;
  readonly verdict: "passed" | "failed" | "skipped";
  readonly detail: string;
}

export interface EligibilityVerdict {
  readonly eligible: boolean;
  readonly checks: readonly EligibilityCheck[];
  readonly issues: readonly IncidentIssue[];
}

export const GITHUB_ERROR_CODES = [
  "authentication_failed",
  "access_denied",
  "not_found",
  "rate_limited",
  "server_error",
  "malformed_response",
  "network_error"
] as const;
export type GitHubErrorCode = (typeof GITHUB_ERROR_CODES)[number];

/** Carries no credential material: only a status code and a bounded server-supplied detail. */
export class GitHubApiError extends Error {
  readonly retryAfterSeconds: number | null;

  constructor(
    readonly code: GitHubErrorCode,
    message: string,
    readonly status: number | null,
    readonly detail: string | null = null,
    retryAfterSeconds: number | null = null
  ) {
    super(message);
    this.name = "GitHubApiError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
