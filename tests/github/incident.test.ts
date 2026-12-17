import { describe, expect, it } from "vitest";
import { GitHubTransport } from "../../src/github/transport.js";
import { staticCredentialProvider } from "../../src/github/auth.js";
import { createGitHubActionsSource, collectIncident, IncidentIncomplete } from "../../src/github/source.js";
import { assessIncident, toInvestigationRequest, IncidentNotEligible } from "../../src/github/incident.js";
import { GitHubApiError, type GitHubIncident } from "../../src/github/types.js";
import { MAX_LOG_BYTES } from "../../src/github/operations.js";
import {
  BASE_SHA,
  LINT_LOG_PATH,
  LIST_PATH,
  JOB_LINT,
  JOB_VITEST,
  JOBS_PATH,
  PR_NUMBER,
  PR_PATH,
  PR_SHA,
  RUN_ID,
  STALE_PR_SHA,
  VITEST_LOG_PATH,
  WORKFLOW_RUN_PATH,
  happyRoutes,
  jobsPayload,
  json,
  lintJob,
  pullRequestPayload,
  response,
  scriptedFetcher,
  vitestJob,
  workflowRunPayload,
  type Route
} from "./fixtures.js";

const RETRIEVED_AT = "2026-03-01T11:00:00.000Z";
const NO_DIGEST = { expectedImageDigest: null } as const;

function sourceFor(routes: Record<string, Route | readonly Route[]>) {
  const { fetcher, requests } = scriptedFetcher(routes);
  const source = createGitHubActionsSource({
    transport: new GitHubTransport({
      baseUrl: "https://api.github.com",
      credentials: staticCredentialProvider(null),
      fetcher,
      sleep: async () => undefined
    }),
    source: "live",
    apiBase: "https://api.github.com"
  });
  return { source, requests };
}

/** Collects an incident and returns whatever was thrown, typed as the error class under test. */
async function collectError(routes: Record<string, Route | readonly Route[]>): Promise<Error> {
  const { source } = sourceFor(routes);
  return (await collectIncident({
    source,
    repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
    runId: RUN_ID,
    retrievedAt: RETRIEVED_AT
  }).catch((caught: unknown) => caught)) as Error;
}

async function incidentFor(routes: Record<string, Route | readonly Route[]>): Promise<GitHubIncident> {
  const { source } = sourceFor(routes);
  return collectIncident({
    source,
    repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
    runId: RUN_ID,
    retrievedAt: RETRIEVED_AT
  });
}

function withRun(patch: Record<string, Route | readonly Route[]>): Record<string, Route | readonly Route[]> {
  return { ...happyRoutes(), ...patch };
}

describe("github incident: accepted case", () => {
  it("normalizes a failed pull-request run into an eligible incident", async () => {
    const incident = await incidentFor(happyRoutes());

    expect(incident.repository.id).toBe("github.com/acme/shop");
    expect(incident.run.event).toBe("pull_request");
    expect(incident.run.conclusion).toBe("failure");
    expect(incident.pullRequest.number).toBe(PR_NUMBER);
    expect(incident.pullRequest.baseSha).toBe(BASE_SHA);
    expect(incident.pullRequest.headSha).toBe(PR_SHA);
    expect(incident.run.headSha).toBe(PR_SHA);

    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues).toEqual([]);
    expect(verdict.eligible).toBe(true);
    expect(verdict.checks.find((entry) => entry.check === "image_digest")?.verdict).toBe("skipped");
  });

  it("derives the InvestigationRequest from the verified commits, not from the logs", async () => {
    const request = toInvestigationRequest(await incidentFor(happyRoutes()), NO_DIGEST);

    expect(request.repository).toBe("github.com/acme/shop");
    expect(request.baseCommit.sha).toBe(BASE_SHA);
    expect(request.baseCommit.ref).toBe("refs/heads/main");
    expect(request.prCommit.sha).toBe(PR_SHA);
    expect(request.prCommit.ref).toBe(`refs/pull/${PR_NUMBER}/head`);
    expect(request.profile.testRunner).toBe("vitest");
    expect(request.title).toContain(`#${PR_NUMBER}`);
  });
});

describe("github incident: rejected run and association cases", () => {
  it("rejects a successful workflow even when the rest of the run looks investigable", async () => {
    const incident = await incidentFor(
      withRun({ [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ conclusion: "success" })) })
    );

    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.eligible).toBe(false);
    expect(verdict.issues.map((issue) => issue.code)).toContain("run_not_failed");
    expect(() => toInvestigationRequest(incident, NO_DIGEST)).toThrow(IncidentNotEligible);
  });

  it("rejects a failure that was not triggered by a pull request", async () => {
    const incident = await incidentFor(
      withRun({ [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ event: "push" })) })
    );

    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues.map((issue) => issue.code)).toContain("run_event_unsupported");
  });

  it("does not assume a failed run belongs to a PR when the run reports none", async () => {
    const error = await collectError(withRun({ [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ pull_requests: [] })) }));

    expect(error).toBeInstanceOf(IncidentIncomplete);
    expect((error as IncidentIncomplete).code).toBe("pull_request_unresolved");
    expect(error.message).toContain("no associated pull request");
  });

  it("rejects a PR whose head commit is not the run head commit", async () => {
    const error = await collectError(
      withRun({ [PR_PATH]: json(pullRequestPayload({ head: { sha: STALE_PR_SHA, ref: "feature/discount" } })) })
    );

    expect(error).toBeInstanceOf(IncidentIncomplete);
    expect(error.message).toContain("does not match run head");
  });

  it("drops runs without a pull-request association from the failed-run listing", async () => {
    const { source } = sourceFor(
      withRun({
        [LIST_PATH]: json({
          total_count: 2,
          workflow_runs: [
            workflowRunPayload(),
            workflowRunPayload({ id: 9002, event: "push", pull_requests: [] })
          ]
        })
      })
    );
    const runs = await source.listFailedPullRequestRuns({ owner: "acme", name: "shop", id: "github.com/acme/shop" }, 20);
    expect(runs.map((run) => run.runId)).toEqual([RUN_ID]);
  });
});

describe("github incident: missing commit SHAs", () => {
  it("rejects a pull request with no base commit SHA", async () => {
    const error = (await collectError(
      withRun({ [PR_PATH]: json(pullRequestPayload({ base: { sha: "", ref: "main" } })) })
    )) as GitHubApiError;

    expect(error).toBeInstanceOf(GitHubApiError);
    expect(error.code).toBe("malformed_response");
    expect(error.message).toContain("pull request.base.sha");
  });

  it("rejects a pull request with no head commit SHA", async () => {
    const error = (await collectError(
      withRun({ [PR_PATH]: json(pullRequestPayload({ head: { ref: "feature/discount" } })) })
    )) as GitHubApiError;

    expect(error.code).toBe("malformed_response");
    expect(error.message).toContain("pull request.head.sha");
  });

  it("rejects an abbreviated run head SHA instead of expanding it", async () => {
    const error = (await collectError(
      withRun({ [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ head_sha: PR_SHA.slice(0, 7) })) })
    )) as GitHubApiError;

    expect(error.code).toBe("malformed_response");
    expect(error.message).toContain("full 40 character commit SHA");
  });

  it("rejects identical base and PR commits, since nothing can be compared", async () => {
    const incident = await incidentFor(
      withRun({ [PR_PATH]: json(pullRequestPayload({ base: { sha: PR_SHA, ref: "main" } })) })
    );
    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues.map((issue) => issue.code)).toContain("revisions_identical");
  });
});

describe("github incident: jobs", () => {
  it("records every job but fetches logs only for failed ones", async () => {
    const { source, requests } = sourceFor(happyRoutes());
    const incident = await collectIncident({
      source,
      repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
      runId: RUN_ID,
      retrievedAt: RETRIEVED_AT
    });

    expect(incident.jobs.map((job) => job.jobId)).toEqual([JOB_LINT, JOB_VITEST]);
    expect(incident.failedJobIds).toEqual([JOB_VITEST]);
    expect(incident.logs.map((log) => log.jobId)).toEqual([JOB_VITEST]);
    const logRequests = requests.filter((request) => request.url.includes("/logs"));
    expect(logRequests).toHaveLength(1);
    expect(logRequests[0]?.url).toContain(`${JOB_VITEST}/logs`);
  });

  it("caps log downloads per incident", async () => {
    const failing = [lintJob(), vitestJob()].map((job, index) => ({
      ...job,
      id: 8000 + index,
      conclusion: "failure"
    }));
    const { source, requests } = sourceFor(
      withRun({
        [JOBS_PATH]: json(jobsPayload(failing)),
        [`/repos/acme/shop/actions/jobs/8000/logs`]: response(200, "log a"),
        [`/repos/acme/shop/actions/jobs/8001/logs`]: response(200, "log b")
      })
    );
    const incident = await collectIncident({
      source,
      repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
      runId: RUN_ID,
      retrievedAt: RETRIEVED_AT,
      maxLogs: 1
    });

    expect(incident.failedJobIds).toEqual([8000, 8001]);
    expect(incident.logs).toHaveLength(1);
    expect(requests.filter((request) => request.url.includes("/logs"))).toHaveLength(1);
  });

  it("reports a run with no failed job as not eligible", async () => {
    const incident = await incidentFor(
      withRun({ [JOBS_PATH]: json(jobsPayload([lintJob(), { ...vitestJob(), conclusion: "success" }])) })
    );
    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues.map((issue) => issue.code)).toContain("failed_jobs_missing");
    expect(verdict.issues.map((issue) => issue.code)).toContain("logs_unavailable");
  });

  it("maps the Vitest job to the supported investigation profile", async () => {
    const incident = await incidentFor(happyRoutes());
    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.checks.find((entry) => entry.check === "vitest_job")).toMatchObject({
      verdict: "passed"
    });
    expect(verdict.checks.find((entry) => entry.check === "workflow_profile")).toMatchObject({
      verdict: "passed"
    });
  });

  it("rejects a workflow outside the verified profile", async () => {
    const incident = await incidentFor(
      withRun({ [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ name: "deploy" })) })
    );
    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues.map((issue) => issue.code)).toContain("workflow_unsupported");
  });

  it("rejects an incident whose jobs do not name a Vitest run", async () => {
    const incident = await incidentFor(
      withRun({ [JOBS_PATH]: json(jobsPayload([lintJob(), { ...vitestJob(), name: "test (e2e)" }])) })
    );
    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues.map((issue) => issue.code)).toContain("vitest_job_missing");
  });
});

describe("github incident: log availability", () => {
  it("records a missing log as missing and refuses to investigate", async () => {
    const incident = await incidentFor(withRun({ [VITEST_LOG_PATH]: response(404, { message: "Not Found" }) }));

    const log = incident.logs[0];
    expect(log?.outcome).toBe("missing");
    expect(log?.sha256).toBeNull();
    expect(log?.content).toBe("");

    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues.map((issue) => issue.code)).toContain("logs_unavailable");
    expect(() => toInvestigationRequest(incident, NO_DIGEST)).toThrow(IncidentNotEligible);
  });

  it("records a denied log as access_denied", async () => {
    const incident = await incidentFor(withRun({ [VITEST_LOG_PATH]: response(403, { message: "Forbidden" }) }));
    expect(incident.logs[0]?.outcome).toBe("access_denied");
  });

  it("keeps an oversized log as a truncated prefix and still allows the investigation", async () => {
    const oversized = `${"x".repeat(MAX_LOG_BYTES)}\nFAIL src/cart.test.ts\n`;
    const incident = await incidentFor(withRun({ [VITEST_LOG_PATH]: response(200, oversized) }));

    const log = incident.logs[0];
    expect(log?.outcome).toBe("truncated");
    expect(Buffer.byteLength(log?.content ?? "", "utf8")).toBe(MAX_LOG_BYTES);
    expect(log?.detail).toContain("truncated");
    expect(log?.sha256).toMatch(/^[0-9a-f]{64}$/);

    const verdict = assessIncident(incident, NO_DIGEST);
    expect(verdict.issues).toEqual([]);
    expect(verdict.eligible).toBe(true);
  });

  it("redacts a token-shaped string that appears in CI output", async () => {
    const token = "ghp_FAKE0000000000000000000000000000000000";
    const incident = await incidentFor(
      withRun({ [VITEST_LOG_PATH]: { status: 200, body: `env says ${token} and then fails` } })
    );
    expect(incident.logs[0]?.content).not.toContain(token);
    expect(incident.logs[0]?.content).toContain("[REDACTED:github-token]");
    expect(incident.logs[0]?.outcome).toBe("retrieved");
  });
});

describe("github incident: transport failures at the source boundary", () => {
  it("surfaces an authentication failure instead of an empty incident", async () => {
    const { source } = sourceFor(withRun({ [WORKFLOW_RUN_PATH]: response(401, { message: "Bad credentials" }) }));
    await expect(
      collectIncident({
        source,
        repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
        runId: RUN_ID,
        retrievedAt: RETRIEVED_AT
      })
    ).rejects.toMatchObject({ code: "authentication_failed" });
  });

  it("surfaces an exhausted rate limit instead of partial data", async () => {
    const { source } = sourceFor(
      withRun({ [JOBS_PATH]: response(403, { message: "API rate limit exceeded" }, { "retry-after": "30" }) })
    );
    await expect(
      collectIncident({
        source,
        repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
        runId: RUN_ID,
        retrievedAt: RETRIEVED_AT
      })
    ).rejects.toMatchObject({ code: "rate_limited", retryAfterSeconds: 30 });
  });

  it("surfaces a server error rather than treating the run as having no jobs", async () => {
    const { source } = sourceFor(withRun({ [JOBS_PATH]: response(503, "unavailable") }));
    await expect(
      collectIncident({
        source,
        repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
        runId: RUN_ID,
        retrievedAt: RETRIEVED_AT
      })
    ).rejects.toMatchObject({ code: "server_error" });
  });

  it("rejects a well-formed JSON body of the wrong shape", async () => {
    const { source } = sourceFor(withRun({ [JOBS_PATH]: json({ jobs: "not-an-array" }) }));
    await expect(
      collectIncident({
        source,
        repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
        runId: RUN_ID,
        retrievedAt: RETRIEVED_AT
      })
    ).rejects.toMatchObject({ code: "malformed_response" });
  });

  it("treats an unavailable log as unavailable and blocks the investigation", async () => {
    const incident = await incidentFor(withRun({ [VITEST_LOG_PATH]: response(500, "boom") }));
    expect(incident.logs[0]?.outcome).toBe("unavailable");
    expect(assessIncident(incident, NO_DIGEST).issues.map((issue) => issue.code)).toContain("logs_unavailable");
  });

  it("never issues a mutating request while building an incident", async () => {
    const { source, requests } = sourceFor(happyRoutes());
    await collectIncident({
      source,
      repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
      runId: RUN_ID,
      retrievedAt: RETRIEVED_AT
    });
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });
});
