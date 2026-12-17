// Read-only GitHub Actions API operations. Every call is a GET; nothing here can mutate GitHub.
import { sha256Hex } from "../canonical.js";
import { redactSecrets } from "../redact.js";
import type { Transport } from "./transport.js";
import {
  asArray,
  asFullSha,
  asIsoTimestamp,
  asNumber,
  asRecord,
  asString,
  optionalString
} from "./shape.js";
import type {
  JobLogArtifact,
  PullRequestMetadata,
  RepositoryIdentity,
  WorkflowJobSummary,
  WorkflowRunIdentity
} from "./types.js";

export const MAX_LOG_BYTES = 256 * 1024;
const MAX_LOG_LINES = 5000;
const MAX_LOG_PAGES = 10;
const MAX_PULL_REQUEST_CANDIDATES = 10;

export interface RunSummary {
  readonly runId: number;
  readonly workflowName: string;
  readonly event: string;
  readonly conclusion: string | null;
  readonly headSha: string;
  readonly htmlUrl: string;
  readonly createdAt: string;
  readonly pullRequestNumbers: readonly number[];
}

export function toRunSummary(value: unknown): RunSummary {
  const run = asRecord(value, "workflow run");
  const pullRequests = run.pull_requests === undefined || run.pull_requests === null
    ? []
    : asArray(run.pull_requests, "workflow run.pull_requests").map((entry) => asNumber(asRecord(entry, "pull_request").number, "pull_request.number"));
  return {
    runId: asNumber(run.id, "workflow run.id"),
    workflowName: asString(run.name ?? run.workflow_id ?? "unnamed", "workflow run.name"),
    event: asString(run.event, "workflow run.event"),
    conclusion: optionalString(run.conclusion),
    headSha: asString(run.head_sha, "workflow run.head_sha"),
    htmlUrl: asString(run.html_url, "workflow run.html_url"),
    createdAt: asIsoTimestamp(run.created_at, "workflow run.created_at"),
    pullRequestNumbers: [...new Set(pullRequests)]
  };
}

export function toWorkflowRunIdentity(value: unknown): WorkflowRunIdentity {
  const run = asRecord(value, "workflow run");
  const summary = toRunSummary(run);
  return {
    runId: summary.runId,
    workflowId: asNumber(run.workflow_id, "workflow run.workflow_id"),
    attempt: typeof run.run_attempt === "number" ? run.run_attempt : 1,
    workflowName: summary.workflowName,
    event: summary.event,
    status: asString(run.status, "workflow run.status"),
    conclusion: summary.conclusion,
    // The run's head_sha is the PR head for pull_request events; it is not the base SHA.
    headSha: asFullSha(run.head_sha, "workflow run.head_sha"),
    headBranch: asString(run.head_branch, "workflow run.head_branch"),
    htmlUrl: summary.htmlUrl,
    createdAt: summary.createdAt,
    updatedAt: asIsoTimestamp(run.updated_at, "workflow run.updated_at"),
    pullRequestNumbers: summary.pullRequestNumbers
  };
}

export function toPullRequestMetadata(value: unknown): PullRequestMetadata {
  const pr = asRecord(value, "pull request");
  const base = asRecord(pr.base, "pull request.base");
  const head = asRecord(pr.head, "pull request.head");
  return {
    number: asNumber(pr.number, "pull request.number"),
    title: asString(pr.title, "pull request.title"),
    state: asString(pr.state, "pull request.state"),
    merged: pr.merged === true,
    baseSha: asFullSha(base.sha, "pull request.base.sha"),
    headSha: asFullSha(head.sha, "pull request.head.sha"),
    baseRef: asString(base.ref, "pull request.base.ref"),
    headRef: asString(head.ref, "pull request.head.ref"),
    htmlUrl: asString(pr.html_url, "pull request.html_url")
  };
}

export function toJobSummaries(value: unknown): WorkflowJobSummary[] {
  const payload = asRecord(value, "workflow jobs");
  return asArray(payload.jobs, "workflow jobs.jobs").map((entry) => {
    const job = asRecord(entry, "workflow job");
    return {
      jobId: asNumber(job.id, "workflow job.id"),
      name: asString(job.name, "workflow job.name"),
      status: asString(job.status, "workflow job.status"),
      conclusion: optionalString(job.conclusion),
      startedAt: optionalString(job.started_at),
      completedAt: optionalString(job.completed_at)
    };
  });
}

/**
 * Fetches one job log and normalizes it.
 * The log endpoint redirects to signed storage; the redirect is followed WITHOUT the credential, so
 * a redirect target never receives a token. Bodies are capped before they are held in memory.
 */
export async function fetchJobLog(transport: Transport, repository: RepositoryIdentity, jobId: number): Promise<JobLogArtifact> {
  let raw: string;
  try {
    raw = (await transport.get(
      `/repos/${repository.owner}/${repository.name}/actions/jobs/${jobId}/logs`,
      { json: false, follow: false }
    )) as string;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (error instanceof Error && (code === "not_found" || code === "access_denied" || code === "server_error" || code === "rate_limited" || code === "authentication_failed" || code === "network_error")) {
      const outcome = code === "not_found" ? "missing" : code === "access_denied" || code === "authentication_failed" ? "access_denied" : "unavailable";
      return {
        jobId,
        outcome,
        bytes: 0,
        lineCount: 0,
        content: "",
        sha256: null,
        detail: error.message
      };
    }
    throw error;
  }

  const originalBytes = Buffer.byteLength(raw, "utf8");
  const redacted = redactSecrets(raw.split("\n").slice(0, MAX_LOG_LINES).join("\n")).text;
  const clipped = Buffer.from(redacted, "utf8").subarray(0, MAX_LOG_BYTES).toString("utf8");
  const truncated = Buffer.byteLength(redacted, "utf8") > MAX_LOG_BYTES || raw.split("\n").length > MAX_LOG_LINES;
  const content = clipped;
  return {
    jobId,
    outcome: truncated ? "truncated" : "retrieved",
    bytes: originalBytes,
    lineCount: content === "" ? 0 : content.split("\n").length,
    content,
    sha256: sha256Hex(content),
    detail: truncated
      ? `redacted and truncated to ${MAX_LOG_BYTES} bytes / ${MAX_LOG_LINES} lines (original ${originalBytes} bytes)`
      : null
  };
}

export interface FailedRunQuery {
  readonly repository: RepositoryIdentity;
  readonly perPage: number;
}

/** Lists failed pull-request workflow runs. Only `event=pull_request` runs that are not cancelled succeed. */
export async function listFailedPullRequestRuns(transport: Transport, query: FailedRunQuery): Promise<RunSummary[]> {
  const payload = await transport.get(
    `/repos/${query.repository.owner}/${query.repository.name}/actions/runs?event=pull_request&status=failure&per_page=${query.perPage}`,
    { json: true }
  );
  const body = asRecord(payload, "workflow runs");
  return asArray(body.workflow_runs, "workflow runs.workflow_runs")
    .map(toRunSummary)
    .filter((run) => run.event === "pull_request" && run.pullRequestNumbers.length > 0);
}

export async function getWorkflowRun(transport: Transport, repository: RepositoryIdentity, runId: number): Promise<WorkflowRunIdentity> {
  return toWorkflowRunIdentity(
    await transport.get(`/repos/${repository.owner}/${repository.name}/actions/runs/${runId}`, { json: true })
  );
}

export async function getJobs(transport: Transport, repository: RepositoryIdentity, runId: number): Promise<WorkflowJobSummary[]> {
  return toJobSummaries(
    await transport.get(`/repos/${repository.owner}/${repository.name}/actions/runs/${runId}/jobs?per_page=100`, { json: true })
  );
}

export async function getPullRequest(
  transport: Transport,
  repository: RepositoryIdentity,
  number: number
): Promise<PullRequestMetadata> {
  return toPullRequestMetadata(
    await transport.get(`/repos/${repository.owner}/${repository.name}/pulls/${number}`, { json: true })
  );
}

/**
 * Resolves the PR a run belongs to. A run is never assumed to belong to a PR: the association the API
 * reports is checked against the PR's own head SHA, and only a match is accepted.
 */
export async function resolvePullRequest(
  transport: Transport,
  repository: RepositoryIdentity,
  run: WorkflowRunIdentity
): Promise<{ readonly pullRequest: PullRequestMetadata | null; readonly reason: string | null }> {
  if (run.pullRequestNumbers.length === 0) {
    return { pullRequest: null, reason: "the workflow run reports no associated pull request" };
  }
  const notes: string[] = [];
  for (const number of run.pullRequestNumbers.slice(0, MAX_PULL_REQUEST_CANDIDATES)) {
    const pullRequest = await getPullRequest(transport, repository, number);
    if (pullRequest.headSha === run.headSha) {
      return { pullRequest, reason: null };
    }
    notes.push(`PR #${number} head ${pullRequest.headSha.slice(0, 12)} does not match run head ${run.headSha.slice(0, 12)}`);
  }
  return { pullRequest: null, reason: `no associated pull request matches the run's head commit (${notes.join("; ")})` };
}
