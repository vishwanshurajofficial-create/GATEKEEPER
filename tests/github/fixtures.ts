// Deterministic GitHub API fixtures: a scripted fetch, so the real transport and operations run.
import type { HttpFetcher, HttpResponse, HttpRequest } from "../../src/github/transport.js";

export const OWNER = "acme";
export const REPO_NAME = "shop";
export const REPO_ID = "github.com/acme/shop";

export const BASE_SHA = "1111111111111111111111111111111111111111";
export const PR_SHA = "2222222222222222222222222222222222222222";
export const STALE_PR_SHA = "3333333333333333333333333333333333333333";

export const RUN_ID = 9001;
export const WORKFLOW_ID = 501;
export const PR_NUMBER = 17;
export const JOB_LINT = 7001;
export const JOB_VITEST = 7002;

export const VITEST_LOG = [
  "Run npx vitest run",
  " FAIL  src/cart.test.ts > cart > applies a percentage discount",
  "AssertionError: expected 4488 to be 4048",
  " Tests  1 failed | 3 passed (4)"
].join("\n");

export interface Route {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export function json(value: unknown): Route {
  return { status: 200, body: JSON.stringify(value) };
}

export const WORKFLOW_RUN_PATH = `/repos/${OWNER}/${REPO_NAME}/actions/runs/${RUN_ID}`;
export const JOBS_PATH = `/repos/${OWNER}/${REPO_NAME}/actions/runs/${RUN_ID}/jobs?per_page=100`;
export const PR_PATH = `/repos/${OWNER}/${REPO_NAME}/pulls/${PR_NUMBER}`;
export const LIST_PATH = `/repos/${OWNER}/${REPO_NAME}/actions/runs?event=pull_request&status=failure&per_page=20`;
export const VITEST_LOG_PATH = `/repos/${OWNER}/${REPO_NAME}/actions/jobs/${JOB_VITEST}/logs`;
export const LINT_LOG_PATH = `/repos/${OWNER}/${REPO_NAME}/actions/jobs/${JOB_LINT}/logs`;

export function workflowRunPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RUN_ID,
    workflow_id: WORKFLOW_ID,
    run_attempt: 1,
    name: "ci",
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    head_sha: PR_SHA,
    head_branch: "feature/discount",
    html_url: `https://github.com/${OWNER}/${REPO_NAME}/actions/runs/${RUN_ID}`,
    created_at: "2026-03-01T10:00:00.000Z",
    updated_at: "2026-03-01T10:06:30.000Z",
    pull_requests: [{ number: PR_NUMBER, head: { sha: PR_SHA }, base: { sha: BASE_SHA } }],
    ...overrides
  };
}

export function pullRequestPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: PR_NUMBER,
    title: "Apply percentage discount",
    state: "open",
    merged: false,
    html_url: `https://github.com/${OWNER}/${REPO_NAME}/pull/${PR_NUMBER}`,
    base: { sha: BASE_SHA, ref: "main" },
    head: { sha: PR_SHA, ref: "feature/discount" },
    ...overrides
  };
}

export function jobsPayload(jobs?: unknown[]): Record<string, unknown> {
  return {
    total_count: jobs?.length ?? 2,
    jobs: jobs ?? [lintJob(), vitestJob()]
  };
}

export function lintJob(): Record<string, unknown> {
  return {
    id: JOB_LINT,
    name: "lint",
    status: "completed",
    conclusion: "success",
    started_at: "2026-03-01T10:00:10.000Z",
    completed_at: "2026-03-01T10:01:00.000Z"
  };
}

export function vitestJob(): Record<string, unknown> {
  return {
    id: JOB_VITEST,
    name: "test (vitest)",
    status: "completed",
    conclusion: "failure",
    started_at: "2026-03-01T10:01:05.000Z",
    completed_at: "2026-03-01T10:06:20.000Z"
  };
}

/** The healthy fixture: a failed pull-request run with one passing and one failing job. */
export function happyRoutes(): Record<string, Route> {
  return {
    [LIST_PATH]: json({ total_count: 1, workflow_runs: [workflowRunPayload()] }),
    [WORKFLOW_RUN_PATH]: json(workflowRunPayload()),
    [JOBS_PATH]: json(jobsPayload()),
    [PR_PATH]: json(pullRequestPayload()),
    [VITEST_LOG_PATH]: { status: 200, body: VITEST_LOG },
    [LINT_LOG_PATH]: { status: 200, body: "lint clean" }
  };
}

export interface FakeFetcher {
  readonly fetcher: HttpFetcher;
  readonly requests: HttpRequest[];
}

/**
 * Scripted fetcher. An unrouted path is a 404 with a GitHub-shaped body, so an accidental extra
 * call shows up as a failure rather than silently succeeding.
 */
export function scriptedFetcher(routes: Record<string, Route | readonly Route[]>): FakeFetcher {
  const requests: HttpRequest[] = [];
  const counters = new Map<string, number>();
  const fetcher: HttpFetcher = async (request) => {
    requests.push(request);
    const path = pathOf(request.url);
    const route = routes[path];
    if (route === undefined) {
      return { status: 404, headers: {}, body: JSON.stringify({ message: "Not Found" }) };
    }
    const sequence = Array.isArray(route) ? route : [route];
    const index = Math.min(counters.get(path) ?? 0, sequence.length - 1);
    counters.set(path, (counters.get(path) ?? 0) + 1);
    const chosen = sequence[index] as Route;
    return { status: chosen.status, headers: chosen.headers ?? {}, body: chosen.body };
  };
  return { fetcher, requests };
}

export function pathOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

export function response(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return { status, headers, body: typeof body === "string" ? body : JSON.stringify(body) };
}
