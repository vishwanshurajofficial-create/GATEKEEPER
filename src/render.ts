// Presentation only. No domain decisions are made here.
import type { InvestigationDiagnosis, InvestigationEvidence, ReplayCapsule } from "./domain.js";
import type { CapsuleVerification } from "./capsule.js";

function pad(label: string): string {
  return label.padEnd(22);
}

export function renderInvestigation(
  evidence: InvestigationEvidence,
  diagnosis: InvestigationDiagnosis,
  capsule: ReplayCapsule,
  capsulePath: string
): string {
  const lines: string[] = [];
  const modeLabel = evidence.executionMode === "simulated" ? "SIMULATED (no tests, Docker or CI runner were executed)" : "REAL";
  lines.push("GATEKEEPER — Counterfactual CI Regression Investigation");
  lines.push("=".repeat(64));
  lines.push(`${pad("Investigation id")}${evidence.investigationId}`);
  lines.push(`${pad("Title")}${evidence.request.title}`);
  lines.push(`${pad("Repository")}${evidence.request.repository}`);
  lines.push(`${pad("Base revision")}${evidence.request.baseCommit.sha} (${evidence.request.baseCommit.ref})`);
  lines.push(`${pad("PR revision")}${evidence.request.prCommit.sha} (${evidence.request.prCommit.ref})`);
  lines.push(`${pad("Execution mode")}${modeLabel}`);
  lines.push(`${pad("Adapter")}${evidence.adapterId}`);
  lines.push("");
  lines.push("Execution conditions");
  lines.push(`- ${pad("command")}${evidence.request.profile.argv.join(" ")}`);
  lines.push(`- ${pad("profile")}${evidence.request.profile.profileId} (${evidence.request.profile.language}/${evidence.request.profile.testRunner})`);
  lines.push(`- ${pad("repetitions")}${evidence.request.profile.repetitions} per revision`);
  lines.push(`- ${pad("base environment")}${JSON.stringify(evidence.environment.base)}`);
  lines.push(`- ${pad("pr environment")}${JSON.stringify(evidence.environment.pr)}`);
  lines.push(
    `- ${pad("equivalence")}${evidence.environment.comparison.equivalent ? "equivalent" : `NOT equivalent: ${evidence.environment.comparison.differences.join("; ")}`}`
  );
  if (evidence.executionSkipped) {
    lines.push(`- ${pad("execution")}skipped: ${evidence.skipReason}`);
  }
  lines.push(`- ${pad("clock")}${evidence.clockKind} (origin ${evidence.clockOrigin})`);
  lines.push("");
  lines.push("Evidence summary (observed facts: every recorded run)");
  lines.push("-".repeat(64));
  lines.push("run      role  rep  outcome      exit   signatures  artifacts");
  for (const run of evidence.runs) {
    lines.push(
      `${run.runId.padEnd(9)}${run.role.padEnd(6)}${String(run.repetition).padEnd(5)}${run.outcome.padEnd(13)}${String(run.exitCode ?? "-").padEnd(7)}${String(run.failureSignatures.length).padEnd(12)}${run.artifacts.length}`
    );
  }
  if (evidence.runs.length === 0) {
    lines.push("(no runs recorded — execution was withheld)");
  }
  lines.push("");
  lines.push("Diagnosis (derived conclusion)");
  lines.push("-".repeat(64));
  lines.push(`${pad("classification")}${diagnosis.classification}`);
  lines.push(`${pad("summary")}${diagnosis.summary}`);
  lines.push(`${pad("base")}${diagnosis.base.passed} pass / ${diagnosis.base.failed} fail / ${diagnosis.base.incomplete} incomplete / ${diagnosis.base.errors} error (of ${diagnosis.base.total})`);
  lines.push(`${pad("pr")}${diagnosis.pr.passed} pass / ${diagnosis.pr.failed} fail / ${diagnosis.pr.incomplete} incomplete / ${diagnosis.pr.errors} error (of ${diagnosis.pr.total})`);
  lines.push(`${pad("base signatures")}${diagnosis.base.failureSignatureIds.length} distinct, ${diagnosis.base.distinctFailureSets.length} failure set(s)`);
  lines.push(`${pad("pr signatures")}${diagnosis.pr.failureSignatureIds.length} distinct, ${diagnosis.pr.distinctFailureSets.length} failure set(s)`);
  lines.push("rules applied:");
  for (const rule of diagnosis.rules) {
    lines.push(`  [${rule.verdict}] ${rule.rule}: ${rule.detail}`);
  }
  if (diagnosis.uncertainties.length > 0) {
    lines.push("uncertainties:");
    for (const uncertainty of diagnosis.uncertainties) {
      lines.push(`  - ${uncertainty}`);
    }
  }
  lines.push("");
  lines.push("Replay capsule");
  lines.push("-".repeat(64));
  lines.push(`${pad("schema")}${capsule.schemaVersion}`);
  lines.push(`${pad("path")}${capsulePath}`);
  lines.push(`${pad("algorithm")}${capsule.integrity.algorithm} over ${capsule.integrity.coveredFields.length} canonical fields`);
  lines.push(`${pad("integrity digest")}${capsule.integrity.digest}`);
  return `${lines.join("\n")}\n`;
}

export function renderVerification(capsulePath: string, verification: CapsuleVerification): string {
  const lines = [
    `Capsule: ${capsulePath}`,
    `Valid: ${verification.valid ? "yes" : "NO"}`,
    `Digest matches: ${verification.digestMatches ? "yes" : "NO"}`,
    `Diagnosis reproducible: ${verification.diagnosisReproducible ? "yes" : "NO"}`,
    `Recomputed digest: ${verification.recomputedDigest || "(not computed)"}`
  ];
  if (verification.issues.length > 0) {
    lines.push("Issues:");
    for (const issue of verification.issues) {
      lines.push(`  - ${issue}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
