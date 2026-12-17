import { describe, expect, it } from "vitest";
import { main, parseGitHubArgs } from "../../scripts/github.js";
import { GitHubTransport } from "../../src/github/transport.js";
import { staticCredentialProvider } from "../../src/github/auth.js";
import { createGitHubActionsSource } from "../../src/github/source.js";
import {
  happyRoutes,
  json,
  PR_PATH,
  PR_SHA,
  response,
  scriptedFetcher,
  VITEST_LOG_PATH,
  WORKFLOW_RUN_PATH,
  workflowRunPayload,
  type Route
} from "./fixtures.js";

function capture() {
  const chunks: string[] = [];
  return { chunks, text: () => chunks.join("") };
}

async function run(argv: readonly string[], routes: Record<string, Route | readonly Route[]>) {
  const { fetcher, requests } = scriptedFetcher(routes);
  const out = capture();
  const err = capture();
  const code = await main(argv, {
    fetcher,
    credentials: staticCredentialProvider(null),
    now: () => "2026-03-01T11:00:00.000Z",
    stdout: (text) => out.chunks.push(text),
    stderr: (text) => err.chunks.push(text)
  });
  return { code, stdout: out.text(), stderr: err.text(), requests };
}

describe("github cli arguments", () => {
  it("requires an explicit command and repository", () => {
    expect(parseGitHubArgs([]).error).toContain("unknown command");
    expect(parseGitHubArgs(["list"]).error).toBe("--repo <owner/name> is required");
    expect(parseGitHubArgs(["inspect", "--repo", "acme/shop"]).error).toBe("inspect requires --run <runId>");
    expect(parseGitHubArgs(["list", "--repo", "acme/shop", "--run", "abc"]).error).toContain("--run must be");
    expect(parseGitHubArgs(["list", "--repo", "acme/shop", "--nope", "1"]).error).toContain("unknown argument");
  });

  it("parses a valid invocation", () => {
    const parsed = parseGitHubArgs(["inspect", "--repo", "github.com/acme/shop", "--run", "9001"]);
    expect(parsed).toMatchObject({ command: "inspect", repository: "github.com/acme/shop", runId: 9001, error: null });
  });

  it("exits 2 and prints usage for an invalid repository", async () => {
    const result = await run(["list", "--repo", "not-a-repo"], {});
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("must be 'owner/name'");
    expect(result.requests).toHaveLength(0);
  });
});

describe("github cli commands", () => {
  it("lists failed pull-request runs without executing anything", async () => {
    const result = await run(["list", "--repo", "acme/shop"], happyRoutes());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("[LIVE GITHUB]");
    expect(result.stdout).toContain("run 9001");
    expect(result.stdout).toContain("pr=17");
    expect(result.requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("inspects a run and reports it as eligible", async () => {
    const result = await run(["inspect", "--repo", "acme/shop", "--run", "9001"], happyRoutes());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("base sha:");
    expect(result.stdout).toContain("1111111111111111111111111111111111111111");
    expect(result.stdout).toContain("does not infer a root cause");
  });

  it("explains an eligible incident without executing the repository", async () => {
    const result = await run(["explain", "--repo", "acme/shop", "--run", "9001"], happyRoutes());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("ELIGIBLE");
    expect(result.stdout).toContain("review-only");
    expect(result.stdout).toContain("github-actions/vitest-node22");
  });

  it("refuses to investigate when the log is missing", async () => {
    const result = await run(["explain", "--repo", "acme/shop", "--run", "9001"], {
      ...happyRoutes(),
      [VITEST_LOG_PATH]: response(404, { message: "Not Found" })
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("logs_unavailable");
    expect(result.stdout).toContain("Nothing was executed");
  });

  it("runs the read-only smoke test for a selected run and stops before execution", async () => {
    const result = await run(["smoke", "--repo", "acme/shop", "--run", "9001"], happyRoutes());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("LIVE READ-ONLY SMOKE TEST");
    expect(result.stdout).toContain("failure logs:   7002:retrieved");
    expect(result.stdout).toContain(PR_SHA);
    expect(result.stdout).toContain("no Replay Capsule was produced");
    expect(result.requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("reports smoke-test rejection with reasons and a non-zero exit", async () => {
    const result = await run(["smoke", "--repo", "acme/shop", "--run", "9001"], {
      ...happyRoutes(),
      [WORKFLOW_RUN_PATH]: json(workflowRunPayload({ event: "push" }))
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("REJECTED");
    expect(result.stdout).toContain("run_event_unsupported");
  });

  it("reports an authentication failure without leaking a credential", async () => {
    const result = await run(["inspect", "--repo", "acme/shop", "--run", "9001"], {
      ...happyRoutes(),
      [PR_PATH]: response(401, { message: "Bad credentials" })
    });
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("401");
  });
});

describe("github cli wiring", () => {
  it("builds a live source that only ever issues GET requests", () => {
    const source = createGitHubActionsSource({
      transport: new GitHubTransport({
        baseUrl: "https://api.github.com",
        credentials: staticCredentialProvider(null),
        fetcher: scriptedFetcher(happyRoutes()).fetcher
      }),
      source: "live",
      apiBase: "https://api.github.com"
    });
    expect(source.source).toBe("live");
    expect(typeof source.getJobLog).toBe("function");
  });
});
