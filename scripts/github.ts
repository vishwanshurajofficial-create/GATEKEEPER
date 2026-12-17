#!/usr/bin/env node
// Read-only GitHub Actions entry point: list failed PR runs, inspect one run, explain eligibility.
import { renderInvestigation } from "../src/render.js";
import { buildInvestigationId } from "../src/orchestrator.js";
import { isDirectExecution } from "../src/cli-support.js";
import { envCredentialProvider, scrubCredential, type CredentialProvider } from "../src/github/auth.js";
import { GitHubTransport, nodeFetch, GITHUB_API_BASE, type HttpFetcher } from "../src/github/transport.js";
import { createGitHubActionsSource, collectIncident, type GitHubActionsSource } from "../src/github/source.js";
import { assessIncident, toInvestigationRequest, IncidentNotEligible, DEFAULT_GITHUB_PROFILE } from "../src/github/incident.js";
import { parseRepositoryIdentity, GitHubApiError, type GitHubIncident, type RepositoryIdentity } from "../src/github/types.js";
import { ReviewOnlyAdapter } from "../src/github/review-adapter.js";
import { DEFAULT_RUNNER_IMAGE } from "../src/github/profile.js";
import { staticCredentialProvider } from "../src/github/auth.js";
import { ghCliCredentialProvider, type GhRunner } from "../src/github/credential-cli.js";
import { investigateGitHubIncident, capsuleWriter, type PipelineReport, type StageReport } from "../src/github/pipeline.js";
import { DockerExecutionAdapter } from "../src/execution/docker/adapter.js";
import { InfrastructureFailure } from "../src/execution/docker/args.js";
import {
  defaultDockerRunner,
  defaultGitRunner,
  probeDocker,
  resolveImageDigest,
  type CommandRunner,
  type ImageIdentityProvenance
} from "../src/execution/docker/cli.js";
import { mkdirSync } from "node:fs";
import { systemClock, type Clock, type InvestigationRequest } from "../src/domain.js";

const USAGE = [
  "Usage:",
  "  npm run github -- list --repo <owner/name> [--limit <n>]",
  "  npm run github -- inspect --repo <owner/name> --run <runId>",
  "  npm run github -- explain --repo <owner/name> --run <runId>",
  "  npm run github -- smoke --repo <owner/name> --run <runId>   (read-only live check)",
  "  npm run github -- investigate --repo <owner/name> --run <runId> [--live-credentials] [--out <dir>]",
  "",
  "Read-only: every request is a GitHub GET. Nothing is created, pushed, commented on or merged.",
  "Set GATEKEEPER_GITHUB_TOKEN (or GH_TOKEN / GITHUB_TOKEN) for private repositories.",
  "Live data is labelled [LIVE GITHUB]; fixtures are labelled [FIXTURE]."
].join("\n");

export type GitHubCommand = "list" | "inspect" | "explain" | "smoke" | "investigate";

export interface GitHubArgs {
  readonly command: GitHubCommand;
  readonly repository: string;
  readonly runId: number | null;
  readonly limit: number;
  /** Explicit opt-in: only `investigate` reads the keyring, and only when asked. */
  readonly liveCredentials: boolean;
  /** Directory for the sealed capsule; null keeps it in memory. */
  readonly out: string | null;
  readonly error: string | null;
}

export function parseGitHubArgs(argv: readonly string[]): GitHubArgs {
  const [command, ...rest] = argv;
  if (
    command !== "list" &&
    command !== "inspect" &&
    command !== "explain" &&
    command !== "smoke" &&
    command !== "investigate"
  ) {
    return {
      command: "list",
      repository: "",
      runId: null,
      limit: 20,
      liveCredentials: false,
      out: null,
      error: `unknown command '${command ?? ""}'`
    };
  }
  const typedCommand: GitHubCommand = command;
  let repository = "";
  let runId: number | null = null;
  let limit = 20;
  let liveCredentials = false;
  let out: string | null = null;
  const base = (): Omit<GitHubArgs, "error"> => ({ command: typedCommand, repository, runId, limit, liveCredentials, out });
  const queue = [...rest];
  while (queue.length > 0) {
    const flag = queue.shift();
    if (flag === "--live-credentials") {
      liveCredentials = true;
      continue;
    }
    const value = queue.shift();
    if (flag !== "--repo" && flag !== "--run" && flag !== "--limit" && flag !== "--out") {
      return { ...base(), error: `unknown argument '${flag}'` };
    }
    if (value === undefined) {
      return { ...base(), error: `missing value for ${flag}` };
    }
    if (flag === "--repo") {
      repository = value;
    } else if (flag === "--out") {
      out = value;
    } else if (flag === "--run") {
      const parsed = Number.parseInt(value, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { ...base(), error: `--run must be a positive integer: ${value}` };
      }
      runId = parsed;
    } else {
      const parsed = Number.parseInt(value, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { ...base(), error: `--limit must be a positive integer: ${value}` };
      }
      limit = Math.min(parsed, 100);
    }
  }
  if (repository === "") {
    return { ...base(), error: "--repo <owner/name> is required" };
  }
  if (command !== "list" && runId === null) {
    return { ...base(), error: `${command} requires --run <runId>` };
  }
  if (liveCredentials && command !== "investigate") {
    return { ...base(), error: "--live-credentials is only accepted by investigate" };
  }
  return { ...base(), error: null };
}

export interface GitHubCliDeps {
  readonly credentials?: CredentialProvider;
  readonly fetcher?: HttpFetcher;
  readonly apiBase?: string;
  readonly now?: () => string;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  // Injected only for the `investigate` pipeline; production uses the defaults below.
  readonly ghCredentials?: CredentialProvider;
  readonly ghRunner?: GhRunner;
  readonly defaultOutDir?: string;
  readonly dockerRunner?: CommandRunner;
  readonly gitRunner?: CommandRunner;
  readonly resolveImage?: (reference: string) => Promise<{ digest: string; provenance: ImageIdentityProvenance }>;
  readonly createAdapter?: Parameters<typeof investigateGitHubIncident>[0]["createAdapter"];
  readonly acquire?: Parameters<typeof investigateGitHubIncident>[0]["acquire"];
  readonly imageReference?: string;
  readonly runtimeLabel?: string;
  readonly clock?: Clock;
}

function liveSource(deps: GitHubCliDeps): GitHubActionsSource {
  const apiBase = deps.apiBase ?? GITHUB_API_BASE;
  return createGitHubActionsSource({
    transport: new GitHubTransport({
      baseUrl: apiBase,
      credentials: deps.credentials ?? envCredentialProvider(),
      fetcher: deps.fetcher ?? nodeFetch
    }),
    source: "live",
    apiBase
  });
}

export async function main(argv: readonly string[] = process.argv.slice(2), deps: GitHubCliDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const err = deps.stderr ?? ((text: string) => process.stderr.write(text));
  const args = parseGitHubArgs(argv);
  if (args.error !== null) {
    err(`${args.error}\n\n${USAGE}\n`);
    return 2;
  }

  let repository: RepositoryIdentity;
  try {
    repository = parseRepositoryIdentity(args.repository);
  } catch (error) {
    err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }

  const source = liveSource(deps);
  const now = deps.now ?? (() => new Date().toISOString());

  try {
    if (args.command === "list") {
      const runs = await source.listFailedPullRequestRuns(repository, args.limit);
      out(renderRunList(repository, runs));
      return 0;
    }

    if (args.command === "investigate") {
      return await investigateCommand(args, repository, deps, out, err);
    }

    const incident = await collectIncident({
      source,
      repository,
      runId: args.runId as number,
      retrievedAt: now()
    });

    if (args.command === "inspect") {
      out(renderIncident(incident));
      return 0;
    }

    if (args.command === "smoke") {
      return renderSmoke(incident, out);
    }

    return renderExplanation(incident, out);
  } catch (error) {
    if (error instanceof IncidentNotEligible) {
      out(renderVerdictLines(error.verdict, "REJECTED"));
      return 1;
    }
    const message = error instanceof Error ? error.message : String(error);
    err(`${message}\n`);
    if (error instanceof GitHubApiError) {
      return error.code === "authentication_failed" ? 3 : 1;
    }
    return 1;
  }
}

/**
 * `investigate`: the full pipeline. The keyring is read only on explicit opt-in, and a failure to read
 * it is an error with no fallback to anonymous access.
 */
async function investigateCommand(
  args: GitHubArgs,
  repository: RepositoryIdentity,
  deps: GitHubCliDeps,
  out: (text: string) => void,
  err: (text: string) => void
): Promise<number> {
  let token: string | null;
  if (args.liveCredentials) {
    try {
      token = await (deps.ghCredentials ?? ghCliCredentialProvider({ runner: deps.ghRunner })).read();
    } catch (error) {
      err(`cannot use the GitHub CLI credential: ${error instanceof Error ? error.message : String(error)}\n`);
      err("Refusing to continue: an explicitly requested credential failed, and there is no anonymous fallback.\n");
      return 3;
    }
  } else {
    token = await (deps.credentials ?? envCredentialProvider()).read();
  }

  const outDir = args.out ?? (deps.defaultOutDir ?? "capsules");
  mkdirSync(outDir, { recursive: true });

  const dockerRunner = deps.dockerRunner ?? defaultDockerRunner;
  const resolveImage = deps.resolveImage ?? (async (reference: string) => {
    const identity = await resolveImageDigest(dockerRunner, reference);
    return { digest: identity.digest, provenance: identity.provenance };
  });

  const createAdapter = deps.createAdapter ?? (async ({ revisions, digest }) => {
    const availability = await probeDocker(dockerRunner);
    if (!availability.available) {
      throw new InfrastructureFailure(`docker is unavailable: ${availability.reason ?? "unknown reason"}`);
    }
    return new DockerExecutionAdapter({
      imageReference: deps.imageReference ?? DEFAULT_RUNNER_IMAGE,
      imageDigest: digest,
      repositoryPath: revisions.base.root,
      snapshots: { base: revisions.base, pr: revisions.pr },
      runtimeLabel: deps.runtimeLabel ?? "node22.15.0+vitest3.2.4",
      dockerRunner,
      dockerAvailability: { ...availability, digest }
    });
  });

  const report = await investigateGitHubIncident({
    source: sourceWithToken(token, deps),
    repository,
    runId: args.runId as number,
    clock: deps.clock ?? systemClock,
    now: deps.now ?? (() => new Date().toISOString()),
    imageReference: deps.imageReference ?? DEFAULT_RUNNER_IMAGE,
    resolveImage,
    token,
    acquire: deps.acquire,
    createAdapter,
    gitRunner: deps.gitRunner ?? defaultGitRunner,
    writeCapsule: capsuleWriter(outDir),
    onStage: (stage) => out(renderStage(stage))
  });

  out(renderPipelineReport(report));
  if (report.error !== null) {
    err(`${report.error}\n`);
    return 1;
  }
  return 0;
}

function sourceWithToken(token: string | null, deps: GitHubCliDeps): GitHubActionsSource {
  const apiBase = deps.apiBase ?? GITHUB_API_BASE;
  return createGitHubActionsSource({
    transport: new GitHubTransport({
      baseUrl: apiBase,
      credentials: staticCredentialProvider(token),
      fetcher: deps.fetcher ?? nodeFetch
    }),
    source: "live",
    apiBase
  });
}

export function renderStage(stage: StageReport): string {
  const mark = stage.status === "passed" ? "ok  " : stage.status === "failed" ? "FAIL" : "skip";
  return `  ${mark} ${stage.stage.padEnd(12)} ${stage.detail}\n`;
}

export function renderPipelineReport(report: PipelineReport): string {
  const lines = ["", `EXECUTION MODE: REAL = ${report.capsule !== null && report.capsule.executionMode === "real" ? "yes" : "no"}`];
  if (report.capsule !== null) {
    lines.push(
      "",
      `DIAGNOSIS: ${report.capsule.diagnosis.classification}`,
      `  ${report.capsule.diagnosis.summary}`,
      "",
      `CAPSULE: ${report.capsule.capsuleId}`,
      `  execution mode:  ${report.capsule.executionMode}`,
      `  integrity:       ${report.verification?.valid === true ? "verified" : "NOT VERIFIED"}`,
      `  digest:          ${report.verification?.recomputedDigest ?? "-"}`,
      `  diagnosis holds: ${report.verification?.diagnosisReproducible === true ? "yes" : "no"}`,
      `  written:         ${report.capsulePath ?? "(in memory only)"}`
    );
  }
  if (report.image !== null) {
    lines.push("", `IMAGE: ${report.image.reference}`, `  digest:     ${report.image.digest}`, `  provenance: ${report.image.provenance}`);
  }
  if (report.error !== null) {
    lines.push("", `STOPPED AT: ${report.stoppedAt ?? "unknown"}`, `  ${report.error}`, "  No capsule was written for this run.");
  }
  return `${lines.join("\n")}\n`;
}

export function renderRunList(
  repository: RepositoryIdentity,
  runs: readonly { runId: number; workflowName: string; conclusion: string | null; headSha: string; createdAt: string; pullRequestNumbers: readonly number[] }[]
): string {
  const header = `[LIVE GITHUB] failed pull-request runs for ${repository.id} (${runs.length})\n`;
  if (runs.length === 0) {
    return `${header}  none\n`;
  }
  const rows = runs.map((run) =>
    [
      `  run ${run.runId}`,
      `workflow=${run.workflowName}`,
      `conclusion=${run.conclusion ?? "unknown"}`,
      `pr=${run.pullRequestNumbers.join(",")}`,
      `head=${run.headSha.slice(0, 12)}`,
      `created=${run.createdAt}`
    ].join("  ")
  );
  return `${header}${rows.join("\n")}\n`;
}

export function renderIncident(incident: GitHubIncident): string {
  const lines = [
    `[${incident.source === "live" ? "LIVE GITHUB" : "FIXTURE"}] incident for ${incident.repository.id}`,
    `  retrieved:   ${incident.retrievedAt}`,
    `  api base:    ${incident.apiBase}`,
    `  workflow:    ${incident.run.workflowName} (id ${incident.run.workflowId}, attempt ${incident.run.attempt})`,
    `  run:         ${incident.run.runId}  event=${incident.run.event}  conclusion=${incident.run.conclusion ?? "unknown"}`,
    `  pull request: #${incident.pullRequest.number} "${incident.pullRequest.title}" (${incident.pullRequest.state})`,
    `  base sha:    ${incident.pullRequest.baseSha}`,
    `  pr sha:      ${incident.pullRequest.headSha}`,
    `  jobs:        ${incident.jobs.length} total, ${incident.failedJobIds.length} failed`,
    "",
    "  jobs:"
  ];
  for (const job of incident.jobs) {
    lines.push(`    ${job.jobId}  ${job.name.padEnd(22)} ${job.conclusion ?? job.status}`);
  }
  lines.push("", "  retrieved logs (redacted):");
  if (incident.logs.length === 0) {
    lines.push("    none");
  }
  for (const log of incident.logs) {
    lines.push(
      `    job ${log.jobId}  ${log.outcome}  ${log.bytes} bytes  ${log.lineCount} lines  sha256=${log.sha256 === null ? "-" : log.sha256.slice(0, 16)}`
    );
    if (log.detail !== null) {
      lines.push(`      note: ${log.detail}`);
    }
  }
  lines.push(
    "",
    "  Retrieved logs are raw CI output. GATEKEEPER does not infer a root cause from them;",
    "  only the Docker replay produces a diagnosis."
  );
  return `${lines.join("\n")}\n`;
}

export function renderVerdictLines(
  verdict: {
    eligible: boolean;
    checks: readonly { check: string; verdict: string; detail: string }[];
    issues: readonly { code: string; detail: string }[];
  },
  badge: string
): string {
  const lines = [`${badge} eligible=${verdict.eligible}`];
  for (const entry of verdict.checks) {
    const mark = entry.verdict === "passed" ? "ok  " : entry.verdict === "failed" ? "FAIL" : "skip";
    lines.push(`  ${mark} ${entry.check.padEnd(22)} ${entry.detail}`);
  }
  for (const issue of verdict.issues) {
    lines.push(`  RULE ${issue.code.padEnd(22)} ${issue.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

export function renderExplanation(incident: GitHubIncident, out: (text: string) => void): number {
  // No digest is pinned on the GitHub path, so the verdict reports `image_digest: skipped` rather than
  // pretending one was checked. Rendering is not execution, so the plan carries the tag only.
  const verdict = assessIncident(incident, { expectedImageDigest: null });
  out(renderIncident(incident));
  out(renderVerdictLines(verdict, verdict.eligible ? "ELIGIBLE" : "REJECTED"));
  if (!verdict.eligible) {
    out("Not eligible: no investigation request is produced. Nothing was executed.\n");
    return 1;
  }
  const request = toInvestigationRequest(incident, { expectedImageDigest: null });
  out(renderReplayPlan(request, incident));
  out(renderDigestGuidance());
  return 0;
}

/**
 * The live read-only smoke test: one run, its jobs, its PR, its exact commits, its failure logs.
 * It reports what the API returned and stops. It executes nothing and writes nothing.
 */
export function renderSmoke(incident: GitHubIncident, out: (text: string) => void): number {
  const verdict = assessIncident(incident, { expectedImageDigest: null });
  const logOutcomes = incident.logs.map((log) => `${log.jobId}:${log.outcome}`).join(", ") || "none";
  const lines = [
    "LIVE READ-ONLY SMOKE TEST",
    `  repository:     ${incident.repository.id}`,
    `  run:            ${incident.run.runId} (attempt ${incident.run.attempt}, workflow '${incident.run.workflowName}')`,
    `  run event:      ${incident.run.event}`,
    `  run conclusion: ${incident.run.conclusion ?? "unknown"}`,
    `  pull request:   #${incident.pullRequest.number} (${incident.pullRequest.state})`,
    `  base commit:    ${incident.pullRequest.baseSha}`,
    `  pr commit:      ${incident.pullRequest.headSha}`,
    `  jobs:           ${incident.jobs.length} total, ${incident.failedJobIds.length} failed`,
    `  failure logs:   ${logOutcomes}`,
    `  eligibility:    ${verdict.eligible ? "ELIGIBLE" : "REJECTED"}`,
    "",
    "What this proves: the run, its jobs, its PR association, both commit SHAs and its failure logs were",
    "retrieved by GET requests for the selected repository. It proves nothing about the failure cause.",
    "",
    "What this did NOT do: no container ran, no repository code executed, nothing was written to GitHub,",
    "no Replay Capsule was produced. A capsule requires the Docker replay, which is a separate step."
  ];
  if (!verdict.eligible) {
    lines.push("", "Rejection reasons:");
    for (const issue of verdict.issues) {
      lines.push(`  ${issue.code.padEnd(26)} ${issue.detail}`);
    }
  }
  out(`${lines.join("\n")}\n`);
  return verdict.eligible ? 0 : 1;
}

/**
 * Explains the skipped digest check and what a caller must supply. Mission 002's digest is a local
 * image id; it is not embedded here, because a stale constant would report a container that no
 * longer exists as if it were verified.
 */
export function renderDigestGuidance(): string {
  return [
    "",
    "IMAGE IDENTITY (required before any execution):",
    `  the runner image is ${DEFAULT_RUNNER_IMAGE} (a mutable tag, never an identity)`,
    "  resolve it to its immutable id and pass that digest:",
    `    docker image inspect ${DEFAULT_RUNNER_IMAGE} --format '{{.Id}}'`,
    "  resolveGitHubProfile(image, resolver) returns the profile that carries it",
    "  without a digest no execution plan exists, and none is guessed"
  ].join("\n") + "\n";
}

const NO_ADAPTER_REASON =
  "review-only: no execution adapter ran. Pass a verified Docker image digest through the Docker adapter to execute.";

/** Shows the request the engine would receive, executed by the review-only adapter. */
export function renderReplayPlan(request: InvestigationRequest, incident: GitHubIncident): string {
  const reviewAdapter = new ReviewOnlyAdapter();
  const investigationId = buildInvestigationId({
    repository: request.repository,
    baseSha: request.baseCommit.sha,
    prSha: request.prCommit.sha,
    profileId: request.profile.profileId,
    createdAt: incident.retrievedAt
  });
  const lines = [
    "",
    "DERIVED (from the verified incident, not from logs):",
    `  investigation id: ${investigationId}`,
    `  repository:       ${request.repository}`,
    `  base commit:      ${request.baseCommit.sha} (${request.baseCommit.ref})`,
    `  pr commit:        ${request.prCommit.sha} (${request.prCommit.ref})`,
    `  profile:          ${request.profile.profileId} (${request.profile.language} + ${request.profile.testRunner})`,
    `  argv:             ${request.profile.argv.join(" ")}`,
    `  repetitions:      ${request.profile.repetitions}`,
    "",
    NO_ADAPTER_REASON,
    `  adapter: ${reviewAdapter.adapterId}`
  ];
  return `${lines.join("\n")}\n`;
}

export { renderInvestigation, DEFAULT_GITHUB_PROFILE, scrubCredential };

if (isDirectExecution(import.meta.url)) {
  process.exitCode = await main();
}
