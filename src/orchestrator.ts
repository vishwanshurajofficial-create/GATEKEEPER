// Orchestration: validate, verify equivalence, execute, collect, diagnose. No presentation here.
import { createFailureSignatures, failureSetId } from "./signature.js";
import { sha256Hex } from "./canonical.js";
import { redactSecrets } from "./redact.js";
import { diagnose } from "./diagnosis.js";
import { assertInvestigationRequest } from "./validate.js";
import { compareEnvironments, verifyProfileEnvironment } from "./execution/environment.js";
import type { ExecutionAdapter } from "./execution/adapter.js";
import type {
  Clock,
  EnvironmentComparison,
  EvidenceArtifact,
  ExecutionEnvironment,
  InvestigationDiagnosis,
  InvestigationEvidence,
  InvestigationRequest,
  RevisionRole,
  TestRun
} from "./domain.js";

export class EnvironmentMismatchSkip extends Error {}

export interface InvestigationResult {
  readonly evidence: InvestigationEvidence;
  readonly diagnosis: InvestigationDiagnosis;
}

export interface OrchestratorDeps {
  readonly adapter: ExecutionAdapter;
  readonly clock: Clock;
  readonly investigationId: string;
}

function artifact(
  artifactId: string,
  kind: EvidenceArtifact["kind"],
  content: string
): EvidenceArtifact {
  return { artifactId, kind, sha256: sha256Hex(content), bytes: Buffer.byteLength(content, "utf8"), content };
}

export async function runInvestigation(
  rawRequest: unknown,
  deps: OrchestratorDeps
): Promise<InvestigationResult> {
  const request = assertInvestigationRequest(rawRequest);
  const roles: readonly RevisionRole[] = ["base", "pr"];

  const environments: Record<RevisionRole, ExecutionEnvironment> = {
    base: await deps.adapter.describeEnvironment({ role: "base", commit: request.baseCommit, profile: request.profile, repetition: 1 }),
    pr: await deps.adapter.describeEnvironment({ role: "pr", commit: request.prCommit, profile: request.profile, repetition: 1 })
  };

  const differences = [
    ...compareEnvironments(environments.base, environments.pr).differences,
    ...verifyProfileEnvironment(request.profile, environments.base).differences,
    ...verifyProfileEnvironment(request.profile, environments.pr).differences
  ];
  const comparison: EnvironmentComparison = { equivalent: differences.length === 0, differences };

  const runs: TestRun[] = [];
  let executionSkipped = false;
  let skipReason: string | null = null;
  let tick = 0;

  if (comparison.equivalent) {
    for (const role of roles) {
      for (let repetition = 1; repetition <= request.profile.repetitions; repetition += 1) {
        const runId = `${role}-r${repetition}`;
        try {
          const result = await deps.adapter.execute({
            role,
            commit: role === "base" ? request.baseCommit : request.prCommit,
            profile: request.profile,
            repetition
          });
          const redacted = redactSecrets(result.rawLog);
          const signatures = createFailureSignatures(result.rawFailures.map((raw) => ({
            testId: raw.testId,
            errorType: raw.errorType,
            message: redactSecrets(raw.message).text
          })));
          const artifacts: EvidenceArtifact[] = [artifact(`${runId}-log`, "test-log", redacted.text)];
          if (signatures.length > 0) {
            artifacts.push(artifact(`${runId}-signatures`, "failure-signature-set", JSON.stringify(signatures)));
          }
          artifacts.push(
            artifact(`${runId}-environment`, "environment", JSON.stringify(result.environment))
          );
          runs.push({
            runId,
            role,
            commitSha: (role === "base" ? request.baseCommit : request.prCommit).sha,
            repetition,
            profileId: request.profile.profileId,
            argv: [...request.profile.argv],
            environment: result.environment,
            startedAt: result.startedAt,
            finishedAt: result.finishedAt,
            durationMs: result.durationMs,
            exitCode: result.exitCode,
            outcome: result.outcome,
            failureSignatures: signatures,
            artifacts,
            executionMode: result.executionMode
          });
        } catch (error) {
          // A failed execution is recorded as missing evidence, never dropped and never a pass.
          const at = deps.clock.at(tick * 1000);
          tick += 1;
          const message = error instanceof Error ? error.message : String(error);
          runs.push({
            runId,
            role,
            commitSha: (role === "base" ? request.baseCommit : request.prCommit).sha,
            repetition,
            profileId: request.profile.profileId,
            argv: [...request.profile.argv],
            environment: environments[role],
            startedAt: at,
            finishedAt: at,
            durationMs: 0,
            exitCode: null,
            outcome: "error",
            failureSignatures: [],
            artifacts: [artifact(`${runId}-log`, "test-log", redactSecrets(message).text)],
            executionMode: deps.adapter.executionMode
          });
        }
      }
    }
  } else {
    executionSkipped = true;
    skipReason = `execution withheld: the execution environments are not equivalent (${differences.join("; ")})`;
  }

  const evidence: InvestigationEvidence = {
    investigationId: deps.investigationId,
    request,
    executionMode: deps.adapter.executionMode,
    adapterId: deps.adapter.adapterId,
    runs,
    environment: { base: environments.base, pr: environments.pr, comparison },
    executionSkipped,
    skipReason,
    clockKind: deps.clock.kind,
    clockOrigin: deps.clock.origin,
    createdAt: deps.clock.at(0)
  };

  return { evidence, diagnosis: diagnose(evidence) };
}

/** Stable key for one run's failure set, used by tests and the renderer. */
export function runFailureSet(run: TestRun): string {
  return failureSetId(run.failureSignatures);
}

export function buildInvestigationId(partial: {
  repository: string;
  baseSha: string;
  prSha: string;
  profileId: string;
  createdAt: string;
}): string {
  return sha256Hex([partial.repository, partial.baseSha, partial.prSha, partial.profileId, partial.createdAt].join("\n")).slice(0, 32);
}
