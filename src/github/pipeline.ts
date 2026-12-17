// End-to-end pipeline: verified incident -> exact revisions -> Docker replay -> verified capsule.
// Every boundary is injected, so the whole path is exercised against fixtures with no live calls.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock, InvestigationRequest, ReplayCapsule } from "../domain.js";
import type { ExecutionAdapter } from "../execution/adapter.js";
import { InfrastructureFailure } from "../execution/docker/args.js";
import type { PreparedSnapshot } from "../execution/docker/snapshot.js";
import type { ImageIdentityProvenance } from "../execution/docker/cli.js";
import type { CommandRunner } from "../execution/docker/cli.js";
import { buildInvestigationId, runInvestigation } from "../orchestrator.js";
import { buildReplayCapsule, serializeCapsule, verifyReplayCapsule, type CapsuleVerification } from "../capsule.js";
import { assessIncident, toInvestigationRequest, type EligibilityOptions } from "./incident.js";
import type { EligibilityVerdict, GitHubIncident } from "./types.js";
import type { RepositoryIdentity } from "./types.js";
import { collectIncident, type GitHubActionsSource } from "./source.js";
import { resolveGitHubProfile } from "./profile.js";
import { acquireExactRevisions } from "./acquisition.js";

export const PIPELINE_STAGES = [
  "incident",
  "eligibility",
  "logs",
  "image",
  "acquisition",
  "execution",
  "diagnosis",
  "capsule"
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export type StageStatus = "passed" | "failed" | "skipped";

export interface StageReport {
  readonly stage: PipelineStage;
  readonly status: StageStatus;
  readonly detail: string;
}

export interface AcquiredRevisions {
  readonly base: PreparedSnapshot;
  readonly pr: PreparedSnapshot;
  readonly dispose?: () => void;
}

/** The snapshot boundary. Real runs fetch exact SHAs; tests inject controlled revisions. */
export type RevisionAcquirer = (input: {
  readonly request: InvestigationRequest;
  readonly token: string | null;
}) => Promise<AcquiredRevisions>;

/** The execution boundary. Real runs build the hardened Docker adapter; tests inject fakes. */
export type AdapterFactory = (input: {
  readonly request: InvestigationRequest;
  readonly revisions: AcquiredRevisions;
  readonly digest: string;
}) => Promise<ExecutionAdapter>;

export interface PipelineDeps {
  readonly source: GitHubActionsSource;
  readonly repository: RepositoryIdentity;
  readonly runId: number;
  readonly clock: Clock;
  readonly now: () => string;
  readonly imageReference: string;
  readonly resolveImage: (reference: string) => Promise<{ digest: string; provenance: ImageIdentityProvenance }>;
  /** Explicit opt-in to the keyring-backed credential. Without it, the read is anonymous. */
  readonly token: string | null;
  readonly acquire?: RevisionAcquirer;
  readonly createAdapter?: AdapterFactory;
  /** Returns the written path, or null to keep the capsule in memory only. */
  readonly writeCapsule?: (contents: string, capsule: ReplayCapsule) => string | null;
  readonly onStage?: (report: StageReport) => void;
  /** Host-side git, used only when the real acquirer runs. Tests inject their own acquirer. */
  readonly gitRunner?: CommandRunner;
}

export interface PipelineReport {
  readonly stages: readonly StageReport[];
  readonly incident: GitHubIncident | null;
  readonly verdict: EligibilityVerdict | null;
  readonly image: { reference: string; digest: string; provenance: ImageIdentityProvenance } | null;
  readonly capsule: ReplayCapsule | null;
  readonly verification: CapsuleVerification | null;
  readonly capsulePath: string | null;
  readonly stoppedAt: PipelineStage | null;
  readonly error: string | null;
}

class StageFailure extends Error {
  constructor(readonly stage: PipelineStage, message: string) {
    super(message);
  }
}

/**
 * Runs the whole pipeline and reports every stage it reached.
 * A failure stops the run at that stage: no capsule is written, and the report says why.
 */
export async function investigateGitHubIncident(deps: PipelineDeps): Promise<PipelineReport> {
  const stages: StageReport[] = [];
  const record = (stage: PipelineStage, status: StageStatus, detail: string): void => {
    const report: StageReport = { stage, status, detail };
    stages.push(report);
    deps.onStage?.(report);
  };

  let incident: GitHubIncident | null = null;
  let verdict: EligibilityVerdict | null = null;
  let image: PipelineReport["image"] = null;
  let capsule: ReplayCapsule | null = null;
  let verification: CapsuleVerification | null = null;
  let capsulePath: string | null = null;
  let acquired: AcquiredRevisions | null = null;

  const finish = (stoppedAt: PipelineStage | null, error: string | null): PipelineReport => ({
    stages,
    incident,
    verdict,
    image,
    capsule,
    verification,
    capsulePath,
    stoppedAt,
    error
  });

  try {
    // 1. incident -----------------------------------------------------------------------------
    incident = await collectIncident({
      source: deps.source,
      repository: deps.repository,
      runId: deps.runId,
      retrievedAt: deps.now()
    });
    record(
      "incident",
      "passed",
      `run ${incident.run.runId} (${incident.run.event}, ${incident.run.conclusion ?? "unknown"}) -> PR #${incident.pullRequest.number}`
    );

    // 2. eligibility --------------------------------------------------------------------------
    verdict = assessIncident(incident, { expectedImageDigest: null });
    if (!verdict.eligible) {
      record("eligibility", "failed", verdict.issues.map((issue) => `${issue.code}: ${issue.detail}`).join("; "));
      return finish("eligibility", "the incident is not eligible for investigation");
    }
    record("eligibility", "passed", `${verdict.checks.length} checks passed`);

    // 3. logs ---------------------------------------------------------------------------------
    const readable = incident.logs.filter((log) => log.outcome === "retrieved" || log.outcome === "truncated");
    record(
      "logs",
      "passed",
      incident.logs.map((log) => `job ${log.jobId} ${log.outcome} sha256=${log.sha256?.slice(0, 12) ?? "-"}`).join("; ")
    );
    if (readable.length === 0) {
      throw new StageFailure("logs", "no readable failure log was retrieved");
    }

    // 4. image identity -----------------------------------------------------------------------
    // Each stage owns its failures: a missing image must not be reported as an execution fault.
    // One resolution, one provenance: the same identity is what both revisions run.
    const identity = await atStage("image", () => deps.resolveImage(deps.imageReference));
    const resolved = await atStage("image", () =>
      resolveGitHubProfile(deps.imageReference, async () => identity.digest, identity.provenance)
    );
    image = { reference: resolved.imageReference, digest: resolved.digest, provenance: resolved.provenance };
    record("image", "passed", `${image.reference} -> ${image.digest} (${image.provenance})`);

    // 5. exact revisions ----------------------------------------------------------------------
    const request = toInvestigationRequest(incident, {
      expectedImageDigest: image.digest,
      profile: resolved.profile
    });
    const acquirer: RevisionAcquirer = deps.acquire ?? defaultAcquirer(deps);
    acquired = await atStage("acquisition", () => acquirer({ request, token: deps.token }));
    assertRevisionsMatch(request, acquired);
    record(
      "acquisition",
      "passed",
      `base ${request.baseCommit.sha.slice(0, 12)} (${acquired.base.fileCount} files), pr ${request.prCommit.sha.slice(0, 12)} (${acquired.pr.fileCount} files)`
    );

    // 6. execution ----------------------------------------------------------------------------
    const factory: AdapterFactory = deps.createAdapter ?? missingAdapter;
    const adapter = await factory({ request, revisions: acquired, digest: image.digest });
    record("execution", "passed", `adapter ${adapter.adapterId} (${adapter.executionMode})`);

    // 7. diagnosis ----------------------------------------------------------------------------
    const investigationId = buildInvestigationId({
      repository: request.repository,
      baseSha: request.baseCommit.sha,
      prSha: request.prCommit.sha,
      profileId: request.profile.profileId,
      createdAt: incident.retrievedAt
    });
    const { evidence, diagnosis } = await runInvestigation(request, {
      adapter,
      clock: deps.clock,
      investigationId
    });
    if (evidence.executionSkipped) {
      throw new StageFailure("diagnosis", `execution was withheld: ${evidence.skipReason ?? "unknown reason"}`);
    }
    record("diagnosis", "passed", `${diagnosis.classification}: ${diagnosis.summary}`);

    // 8. capsule ------------------------------------------------------------------------------
    const sealed = buildReplayCapsule(evidence, diagnosis);
    const checked = verifyReplayCapsule(sealed);
    if (!checked.valid) {
      verification = checked;
      throw new StageFailure("capsule", `capsule verification failed: ${checked.issues.join("; ")}`);
    }
    capsule = sealed;
    verification = checked;
    capsulePath = deps.writeCapsule?.(serializeCapsule(sealed), sealed) ?? null;
    record(
      "capsule",
      "passed",
      `sealed and verified (digest ${checked.recomputedDigest.slice(0, 16)}…)${capsulePath === null ? "" : ` -> ${capsulePath}`}`
    );

    return finish(null, null);
  } catch (error) {
    const stage: PipelineStage = error instanceof StageFailure ? error.stage : "execution";
    const message = error instanceof Error ? error.message : String(error);
    record(stage, "failed", message);
    return finish(stage, message);
  } finally {
    acquired?.dispose?.();
  }
}

/** The Docker-backed acquirer: exact fetch into a scratch bare repo, then the audited archive path. */
function defaultAcquirer(deps: PipelineDeps): RevisionAcquirer {
  return async ({ request, token }) => {
    const scratchRoot = mkdtempSync(join(tmpdir(), "gatekeeper-github-"));
    const gitRunner = deps.gitRunner;
    if (gitRunner === undefined) {
      throw new InfrastructureFailure("no git runner was supplied, so no revision can be acquired");
    }
    try {
      const revisions = await acquireExactRevisions({
        repository: request.repository,
        baseCommit: request.baseCommit,
        prCommit: request.prCommit,
        gitRunner,
        scratchRoot,
        token
      });
      // The snapshots live under scratchRoot, so disposal waits until the pipeline releases them.
      return { base: revisions.base, pr: revisions.pr, dispose: () => rmSync(scratchRoot, { recursive: true, force: true }) };
    } catch (error) {
      rmSync(scratchRoot, { recursive: true, force: true });
      throw error;
    }
  };
}

/** Runs a stage body so any failure it raises is attributed to that stage. */
async function atStage<T>(stage: PipelineStage, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof StageFailure) {
      throw error;
    }
    throw new StageFailure(stage, error instanceof Error ? error.message : String(error));
  }
}

async function missingAdapter(): Promise<ExecutionAdapter> {
  throw new StageFailure("execution", "no execution adapter was supplied; nothing was executed");
}

/**
 * The trust boundary between the API and the container: both extracted snapshots must carry exactly
 * the commits the verified incident named. A mismatch is a stop, never a correction.
 */
export function assertRevisionsMatch(request: InvestigationRequest, revisions: AcquiredRevisions): void {
  const pairs: readonly [string, PreparedSnapshot, string][] = [
    ["base", revisions.base, request.baseCommit.sha],
    ["pr", revisions.pr, request.prCommit.sha]
  ];
  for (const [role, snapshot, expected] of pairs) {
    if (snapshot.commit.sha !== expected) {
      throw new StageFailure(
        "acquisition",
        `${role} snapshot is commit ${snapshot.commit.sha} but the incident named ${expected}`
      );
    }
    if (snapshot.commit.repository !== request.repository) {
      throw new StageFailure(
        "acquisition",
        `${role} snapshot belongs to ${snapshot.commit.repository}, not ${request.repository}`
      );
    }
  }
}

/** Writes a capsule to a directory, creating nothing outside the path it is given. */
export function capsuleWriter(directory: string): (contents: string, capsule: ReplayCapsule) => string {
  return (contents, capsule) => {
    const path = join(directory, `${capsule.capsuleId}.json`);
    writeFileSync(path, contents, { mode: 0o644 });
    return path;
  };
}

export type { GitHubActionsSource, CommandRunner };
