// The injectable GitHub Actions source: transport, operations and normalization, one seam.
import {
  fetchJobLog,
  getJobs,
  getPullRequest,
  getWorkflowRun,
  listFailedPullRequestRuns,
  resolvePullRequest,
  type RunSummary
} from "./operations.js";
import type { Transport } from "./transport.js";
import {
  INCIDENT_SCHEMA_VERSION,
  type GitHubIncident,
  type JobLogArtifact,
  type PullRequestMetadata,
  type RepositoryIdentity,
  type WorkflowJobSummary,
  type WorkflowRunIdentity
} from "./types.js";

export interface GitHubActionsSource {
  readonly source: "live" | "fixture";
  readonly apiBase: string;
  listFailedPullRequestRuns(repository: RepositoryIdentity, perPage: number): Promise<RunSummary[]>;
  getWorkflowRun(repository: RepositoryIdentity, runId: number): Promise<WorkflowRunIdentity>;
  getJobs(repository: RepositoryIdentity, runId: number): Promise<WorkflowJobSummary[]>;
  getPullRequest(repository: RepositoryIdentity, number: number): Promise<PullRequestMetadata>;
  resolvePullRequest(
    repository: RepositoryIdentity,
    run: WorkflowRunIdentity
  ): Promise<{ readonly pullRequest: PullRequestMetadata | null; readonly reason: string | null }>;
  getJobLog(repository: RepositoryIdentity, jobId: number): Promise<JobLogArtifact>;
}

export function createGitHubActionsSource(options: {
  readonly transport: Transport;
  readonly source: "live" | "fixture";
  readonly apiBase: string;
}): GitHubActionsSource {
  const { transport } = options;
  return {
    source: options.source,
    apiBase: options.apiBase,
    listFailedPullRequestRuns: (repository, perPage) =>
      listFailedPullRequestRuns(transport, { repository, perPage }),
    getWorkflowRun: (repository, runId) => getWorkflowRun(transport, repository, runId),
    getJobs: (repository, runId) => getJobs(transport, repository, runId),
    getPullRequest: (repository, number) => getPullRequest(transport, repository, number),
    resolvePullRequest: (repository, run) => resolvePullRequest(transport, repository, run),
    getJobLog: (repository, jobId) => fetchJobLog(transport, repository, jobId)
  };
}

export interface CollectIncidentOptions {
  readonly source: GitHubActionsSource;
  readonly repository: RepositoryIdentity;
  readonly runId: number;
  readonly retrievedAt: string;
  /** Log downloads are bounded per incident so a wide matrix cannot spend an unbounded number of calls. */
  readonly maxLogs?: number;
}

export const DEFAULT_MAX_LOGS = 5;

/**
 * Builds the normalized incident record. Nothing is inferred here: a missing PR, a mismatched SHA
 * or an unreadable log is recorded as exactly that, and root cause is never concluded from logs.
 */
export async function collectIncident(options: CollectIncidentOptions): Promise<GitHubIncident> {
  const { source, repository, runId } = options;
  const run = await source.getWorkflowRun(repository, runId);
  const jobs = await source.getJobs(repository, runId);
  const failedJobIds = jobs
    .filter((job) => job.conclusion === "failure" || job.conclusion === "timed_out")
    .map((job) => job.jobId);

  const resolved = run.pullRequestNumbers.length > 0
    ? await source.resolvePullRequest(repository, run)
    : { pullRequest: null, reason: "the workflow run reports no associated pull request" };

  if (resolved.pullRequest === null) {
    throw new IncidentIncomplete(
      "pull_request_unresolved",
      resolved.reason ?? "no associated pull request could be verified for this workflow run"
    );
  }

  const maxLogs = options.maxLogs ?? DEFAULT_MAX_LOGS;
  const logs: JobLogArtifact[] = [];
  for (const jobId of failedJobIds.slice(0, maxLogs)) {
    logs.push(await source.getJobLog(repository, jobId));
  }

  return {
    schemaVersion: INCIDENT_SCHEMA_VERSION,
    source: source.source,
    apiBase: source.apiBase,
    retrievedAt: options.retrievedAt,
    repository,
    run,
    pullRequest: resolved.pullRequest,
    jobs,
    failedJobIds,
    logs
  };
}

/** A verified-looking incident that is missing something GATEKEEPER refuses to guess about. */
export class IncidentIncomplete extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "IncidentIncomplete";
  }
}
