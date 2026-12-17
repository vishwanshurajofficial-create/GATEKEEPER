// The integration boundary: a verified GitHub incident becomes an InvestigationRequest, or nothing.
import { assertInvestigationRequest } from "../validate.js";
import type { CommitIdentity, ExecutionProfile, InvestigationRequest } from "../domain.js";
import { isFullSha, type EligibilityCheck, type EligibilityVerdict, type GitHubIncident } from "./types.js";

export const GITHUB_VITEST_PROFILE_ID = "github-actions/vitest-node22";

/**
 * The only GitHub Actions workflow GATEKEEPER is willing to investigate.
 * A workflow whose name does not match is rejected, never guessed at.
 */
export const SUPPORTED_WORKFLOW_NAME = "ci";

export const SUPPORTED_EVENT = "pull_request";

export const DEFAULT_GITHUB_PROFILE: ExecutionProfile = {
  profileId: GITHUB_VITEST_PROFILE_ID,
  language: "typescript",
  testRunner: "vitest",
  argv: ["npx", "vitest", "run", "--reporter=json"],
  repetitions: 2,
  timeoutSeconds: 120,
  container: null
};

export interface EligibilityOptions {
  /** The immutable digest the Docker adapter will be required to match. */
  readonly expectedImageDigest: string | null;
  readonly profile?: ExecutionProfile;
}

function check(name: string, verdict: EligibilityCheck["verdict"], detail: string): EligibilityCheck {
  return { check: name, verdict, detail };
}

/**
 * Decides whether an incident may proceed. Every check is reported, including skipped ones,
 * so the CLI can explain a rejection instead of only stating it.
 */
export function assessIncident(incident: GitHubIncident, options: EligibilityOptions): EligibilityVerdict {
  const checks: EligibilityCheck[] = [];
  const issues: { code: string; detail: string }[] = [];
  const { run, pullRequest, repository } = incident;
  const profile = options.profile ?? DEFAULT_GITHUB_PROFILE;

  checks.push(
    run.event === SUPPORTED_EVENT
      ? check("event", "passed", `run event is ${SUPPORTED_EVENT}`)
      : check("event", "failed", `run event is '${run.event}', only '${SUPPORTED_EVENT}' runs are supported`)
  );

  const failedRun = run.conclusion === "failure" || run.conclusion === "timed_out";
  checks.push(
    failedRun
      ? check("run_conclusion", "passed", `run concluded '${run.conclusion}'`)
      : check("run_conclusion", "failed", `run concluded '${run.conclusion ?? "unknown"}', which is not a failure`)
  );

  checks.push(
    repository.owner !== "" && repository.name !== ""
      ? check("repository_identity", "passed", `repository is ${repository.id}`)
      : check("repository_identity", "failed", "repository identity is incomplete")
  );

  const headMatches = pullRequest.headSha === run.headSha;
  checks.push(
    headMatches
      ? check("pr_head_matches_run", "passed", `PR #${pullRequest.number} head equals the run head commit`)
      : check(
          "pr_head_matches_run",
          "failed",
          `PR #${pullRequest.number} head ${pullRequest.headSha.slice(0, 12)} is not the run head ${run.headSha.slice(0, 12)}`
        )
  );

  const baseValid = isFullSha(pullRequest.baseSha);
  checks.push(
    baseValid
      ? check("base_sha", "passed", `base commit is ${pullRequest.baseSha}`)
      : check("base_sha", "failed", "the pull request reports no full base commit SHA")
  );

  const headValid = isFullSha(pullRequest.headSha);
  checks.push(
    headValid
      ? check("pr_sha", "passed", `PR commit is ${pullRequest.headSha}`)
      : check("pr_sha", "failed", "the pull request reports no full head commit SHA")
  );

  checks.push(
    pullRequest.baseSha !== pullRequest.headSha
      ? check("revisions_differ", "passed", "base and PR commits differ")
      : check("revisions_differ", "failed", "base and PR commits are identical, so nothing can be compared")
  );

  const workflowSupported = run.workflowName === SUPPORTED_WORKFLOW_NAME;
  checks.push(
    workflowSupported
      ? check("workflow_profile", "passed", `workflow '${run.workflowName}' maps to ${profile.profileId}`)
      : check(
          "workflow_profile",
          "failed",
          `workflow '${run.workflowName}' has no verified profile; only '${SUPPORTED_WORKFLOW_NAME}' is supported`
        )
  );

  const hasVitestJob = incident.jobs.some((job) => /vitest/i.test(job.name));
  checks.push(
    hasVitestJob
      ? check("vitest_job", "passed", "at least one job name identifies a Vitest step")
      : check("vitest_job", "failed", "no job identifies a Vitest run")
  );

  if (options.expectedImageDigest === null) {
    checks.push(
      check("image_digest", "skipped", "no image digest pinned; the Docker adapter must resolve one before execution")
    );
  } else {
    checks.push(
      /^sha256:[0-9a-f]{64}$/.test(options.expectedImageDigest)
        ? check("image_digest", "passed", `image digest is immutable: ${options.expectedImageDigest.slice(0, 19)}...`)
        : check("image_digest", "failed", "the configured image digest is not an immutable sha256 digest")
    );
  }

  checks.push(
    incident.failedJobIds.length > 0
      ? check("failed_jobs", "passed", `${incident.failedJobIds.length} failed job(s) recorded`)
      : check("failed_jobs", "failed", "the run reports no failed job")
  );

  const readableLogs = incident.logs.filter((log) => log.outcome === "retrieved" || log.outcome === "truncated");
  const logDetail = incident.logs.length === 0
    ? "no log was retrieved for this incident"
    : incident.logs.map((log) => `job ${log.jobId}: ${log.outcome}`).join("; ");
  checks.push(
    readableLogs.length > 0
      ? check("logs_available", "passed", logDetail)
      : check("logs_available", "failed", logDetail)
  );

  const definitions: Record<string, string> = {
    event: "run_event_unsupported",
    run_conclusion: "run_not_failed",
    repository_identity: "repository_identity_invalid",
    pr_head_matches_run: "pr_head_mismatch",
    base_sha: "base_sha_missing",
    pr_sha: "pr_sha_missing",
    revisions_differ: "revisions_identical",
    workflow_profile: "workflow_unsupported",
    vitest_job: "vitest_job_missing",
    image_digest: "image_digest_invalid",
    failed_jobs: "failed_jobs_missing",
    logs_available: "logs_unavailable"
  };
  for (const entry of checks) {
    if (entry.verdict === "failed") {
      issues.push({ code: definitions[entry.check] ?? "unknown", detail: entry.detail });
    }
  }

  return { eligible: issues.length === 0, checks, issues };
}

export class IncidentNotEligible extends Error {
  constructor(readonly verdict: EligibilityVerdict) {
    super(
      `incident is not eligible for investigation: ${verdict.issues.map((issue) => `${issue.code} (${issue.detail})`).join("; ")}`
    );
    this.name = "IncidentNotEligible";
  }
}

/**
 * Maps an eligible incident to a request the existing engine already accepts.
 * The request is re-validated by the engine's own boundary check, so this cannot widen it.
 */
export function toInvestigationRequest(
  incident: GitHubIncident,
  options: EligibilityOptions
): InvestigationRequest {
  const verdict = assessIncident(incident, options);
  if (!verdict.eligible) {
    throw new IncidentNotEligible(verdict);
  }
  const profile = options.profile ?? DEFAULT_GITHUB_PROFILE;
  const { repository, pullRequest } = incident;
  const baseCommit: CommitIdentity = {
    repository: repository.id,
    sha: pullRequest.baseSha,
    ref: `refs/heads/${pullRequest.baseRef}`
  };
  const prCommit: CommitIdentity = {
    repository: repository.id,
    sha: pullRequest.headSha,
    ref: `refs/pull/${pullRequest.number}/head`
  };
  return assertInvestigationRequest({
    repository: repository.id,
    title: `PR #${pullRequest.number}: ${pullRequest.title}`,
    baseCommit,
    prCommit,
    profile
  });
}
