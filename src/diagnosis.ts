// Deterministic diagnosis. No I/O, no clock, no randomness: same evidence, same diagnosis.
import {
  CAPSULE_SCHEMA_VERSION,
  MIN_REPETITIONS,
  type DiagnosisClassification,
  type DiagnosisRuleFinding,
  type InvestigationDiagnosis,
  type InvestigationEvidence,
  type RevisionRole,
  type RevisionSummary,
  type TestRun
} from "./domain.js";
import { compareCodeUnits, sha256Hex } from "./canonical.js";

export class DiagnosisInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiagnosisInputError";
  }
}

function isComplete(run: TestRun): boolean {
  return run.outcome === "passed" || run.outcome === "failed";
}

function signatureSetKey(run: TestRun): string {
  return [...run.failureSignatures.map((signature) => signature.id)].sort(compareCodeUnits).join("+");
}

export function summarizeRevision(role: RevisionRole, runs: readonly TestRun[]): RevisionSummary {
  const own = runs.filter((run) => run.role === role);
  const passed = own.filter((run) => run.outcome === "passed").length;
  const failed = own.filter((run) => run.outcome === "failed").length;
  const incomplete = own.filter((run) => run.outcome === "incomplete").length;
  const errors = own.filter((run) => run.outcome === "error").length;
  const failedRuns = own.filter((run) => run.outcome === "failed");
  const signatureIds = new Set<string>();
  for (const run of failedRuns) {
    for (const signature of run.failureSignatures) {
      signatureIds.add(signature.id);
    }
  }
  const failureSets = new Set(failedRuns.map(signatureSetKey));
  return {
    role,
    total: own.length,
    passed,
    failed,
    incomplete,
    errors,
    complete: own.length > 0 && incomplete === 0 && errors === 0,
    failureSignatureIds: [...signatureIds].sort(compareCodeUnits),
    distinctFailureSets: [...failureSets].sort(compareCodeUnits)
  };
}

function setsEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function isSubset(sub: readonly string[], superSet: readonly string[]): boolean {
  return sub.every((value) => superSet.includes(value));
}

interface Ctx {
  readonly evidence: InvestigationEvidence;
  readonly base: RevisionSummary;
  readonly pr: RevisionSummary;
  readonly rules: DiagnosisRuleFinding[];
  readonly uncertainties: string[];
}

function record(
  ctx: Ctx,
  rule: string,
  verdict: DiagnosisRuleFinding["verdict"],
  detail: string
): DiagnosisRuleFinding["verdict"] {
  ctx.rules.push({ rule, verdict, detail });
  return verdict;
}

type Decision = (ctx: Ctx) => InvestigationDiagnosis;

function decide(classification: DiagnosisClassification, summary: string): Decision {
  return (ctx: Ctx): InvestigationDiagnosis => ({
    classification,
    summary,
    base: ctx.base,
    pr: ctx.pr,
    rules: [...ctx.rules],
    uncertainties: [...ctx.uncertainties]
  });
}

function passCount(summary: RevisionSummary): number {
  return summary.passed;
}

/*
 * Ordered rules. The first rule that fires decides the classification; later rules still record
 * their verdict so the explanation shows what was checked and why it did not decide.
 */
const RULES: readonly { readonly id: string; readonly evaluate: (ctx: Ctx) => Decision | null }[] = [
  {
    // Checked before "no execution": withholding execution BECAUSE the environments differ is an
    // environment mismatch, not an absence of evidence, and must be reported as such.
    id: "R2-environment-equivalence",
    evaluate: (ctx) => {
      const comparison = ctx.evidence.environment.comparison;
      record(
        ctx,
        "R2-environment-equivalence",
        comparison.equivalent ? "not_satisfied" : "satisfied",
        comparison.equivalent
          ? "both revisions ran with an identical execution environment"
          : `material differences: ${comparison.differences.join("; ")}`
      );
      if (comparison.equivalent) {
        return null;
      }
      ctx.uncertainties.push(
        "The revisions were not executed under equivalent conditions, so any difference in outcome is not attributable to the code change alone."
      );
      return decide(
        "environment_mismatch",
        "Environment mismatch: the revisions were executed under materially different conditions, which is not a valid counterfactual comparison."
      );
    }
  },
  {
    id: "R1-no-execution",
    evaluate: (ctx) => {
      const skipped = ctx.evidence.executionSkipped;
      const empty = ctx.base.total === 0 || ctx.pr.total === 0;
      record(
        ctx,
        "R1-no-execution",
        skipped || empty ? "satisfied" : "not_satisfied",
        skipped
          ? `execution was skipped (${ctx.evidence.skipReason ?? "no reason recorded"}); no run observed either revision`
          : empty
            ? "one revision has no runs recorded"
            : "both revisions have runs recorded"
      );
      if (!skipped && !empty) {
        return null;
      }
      ctx.uncertainties.push("No test execution was observed, so nothing can be attributed to either revision.");
      return decide(
        "inconclusive",
        "Inconclusive: the investigation produced no executions to compare, so neither revision was tested under the profile."
      );
    }
  },
  {
    id: "R3-complete-repetitions",
    evaluate: (ctx) => {
      const faults = ctx.evidence.runs.filter((run) => !isComplete(run));
      const shortfall = ctx.base.incomplete + ctx.base.errors + ctx.pr.incomplete + ctx.pr.errors;
      record(
        ctx,
        "R3-complete-repetitions",
        shortfall > 0 ? "satisfied" : "not_satisfied",
        shortfall > 0
          ? `${shortfall} run(s) were incomplete or errored and are counted as missing evidence, not as passes`
          : `every run completed (${ctx.evidence.runs.length} runs)`
      );
      if (shortfall === 0) {
        return null;
      }
      const detail = faults
        .map((run) => `${run.runId}(${run.role}:${run.outcome}${run.exitCode === null ? "" : ` exit=${run.exitCode}`})`)
        .join(", ");
      ctx.uncertainties.push(
        `Incomplete evidence: ${detail}. Missing or incomplete executions are never treated as a passing test.`
      );
      return decide(
        "inconclusive",
        "Inconclusive: at least one repetition did not complete, so the evidence set is incomplete and cannot support a causal claim."
      );
    }
  },
  {
    id: "R4-failure-has-signature",
    evaluate: (ctx) => {
      const unsignatured = ctx.evidence.runs.filter((run) => run.outcome === "failed" && run.failureSignatures.length === 0);
      record(
        ctx,
        "R4-failure-has-signature",
        unsignatured.length > 0 ? "satisfied" : "not_satisfied",
        unsignatured.length > 0
          ? `${unsignatured.length} failed run(s) reported no identifiable failure: ${unsignatured.map((run) => run.runId).join(", ")}`
          : "every failed run carries at least one failure signature"
      );
      if (unsignatured.length === 0) {
        return null;
      }
      ctx.uncertainties.push(
        "A run is marked failed but reports no failure signature. The evidence is internally contradictory."
      );
      return decide(
        "inconclusive",
        "Inconclusive: the evidence is contradictory, because a failed run carries no identifiable failure to compare."
      );
    }
  },
  {
    id: "R5-intermittent",
    evaluate: (ctx) => {
      const unstableRoles: string[] = [];
      for (const summary of [ctx.base, ctx.pr]) {
        const mixedOutcomes = summary.passed > 0 && summary.failed > 0;
        const unstableSignatures = summary.distinctFailureSets.length > 1;
        if (mixedOutcomes || unstableSignatures) {
          unstableRoles.push(
            `${summary.role}(${mixedOutcomes ? `outcomes ${summary.passed} pass/${summary.failed} fail` : ""}${
              mixedOutcomes && unstableSignatures ? " and " : ""
            }${unstableSignatures ? `${summary.distinctFailureSets.length} different failure sets` : ""})`
          );
        }
      }
      record(
        ctx,
        "R5-intermittent",
        unstableRoles.length > 0 ? "satisfied" : "not_satisfied",
        unstableRoles.length > 0
          ? `unstable executions: ${unstableRoles.join(", ")}`
          : "each revision produced one consistent outcome across its repetitions"
      );
      if (unstableRoles.length === 0) {
        return null;
      }
      ctx.uncertainties.push(
        "Repeated executions disagreed with each other, so the failure is not deterministically attributable to either revision."
      );
      return decide(
        "intermittent",
        `Intermittent: repeated executions were inconsistent (${unstableRoles.join(", ")}), so the failure cannot be attributed to the change.`
      );
    }
  },
  {
    id: "R6-preexisting-failure",
    evaluate: (ctx) => {
      const same = setsEqual(ctx.base.failureSignatureIds, ctx.pr.failureSignatureIds);
      const bothFail = ctx.base.failed > 0 && ctx.pr.failed > 0;
      record(
        ctx,
        "R6-preexisting-failure",
        same && bothFail ? "satisfied" : "not_satisfied",
        same && bothFail
          ? `both revisions fail with the same signature set (${ctx.base.failureSignatureIds.length} signature(s)) across all repetitions`
          : "the revisions do not fail with an identical signature set"
      );
      if (!same || !bothFail) {
        return null;
      }
      return decide(
        "preexisting_failure",
        `Pre-existing failure: the base revision already fails with the same ${ctx.base.failureSignatureIds.length} failure signature(s) the PR shows, across ${ctx.base.total} base and ${ctx.pr.total} PR repetitions.`
      );
    }
  },
  {
    id: "R7-pr-regression",
    evaluate: (ctx) => {
      const basePasses = passCount(ctx.base) === ctx.base.total;
      const prFails = ctx.pr.failed === ctx.pr.total;
      const newFailures = ctx.pr.failureSignatureIds.filter((id) => !ctx.base.failureSignatureIds.includes(id));
      const baseAccepted = basePasses || (ctx.base.failed > 0 && ctx.pr.failed > 0);
      const introducesNew = ctx.pr.failureSignatureIds.length > 0 && newFailures.length > 0;
      // One pass against one failure is an anecdote, not causation: each revision needs repeats.
      const enoughEvidence = ctx.base.total >= MIN_REPETITIONS && ctx.pr.total >= MIN_REPETITIONS;
      const satisfied = enoughEvidence && baseAccepted && prFails && introducesNew;
      record(
        ctx,
        "R7-pr-regression",
        satisfied ? "satisfied" : "not_satisfied",
        !enoughEvidence
          ? `insufficient repetitions: base ${ctx.base.total}, PR ${ctx.pr.total}; at least ${MIN_REPETITIONS} per revision are required before attributing causation`
          : satisfied
          ? `${ctx.base.failed === 0 ? "base passes" : "base fails only with pre-existing signatures"} while the PR fails all ${ctx.pr.total} repetitions with ${newFailures.length} new signature(s)`
          : `base ${ctx.base.failed === 0 ? "passes" : "fails"} (${ctx.base.failed}/${ctx.base.total} failed), PR fails ${ctx.pr.failed}/${ctx.pr.total}, new signatures: ${newFailures.length}`
      );
      if (!satisfied) {
        return null;
      }
      const preexisting = ctx.pr.failureSignatureIds.filter((id) => ctx.base.failureSignatureIds.includes(id));
      if (preexisting.length > 0) {
        ctx.uncertainties.push(
          `${preexisting.length} failure signature(s) also occur on the base revision and are not attributable to the PR; only the ${newFailures.length} new signature(s) are.`
        );
      }
      return decide(
        "pr_regression",
        `PR regression: the base revision ${ctx.base.failed === 0 ? "passed all" : `only showed pre-existing failures across`} ${ctx.base.total} repetitions, while the PR failed all ${ctx.pr.total} repetitions with ${newFailures.length} failure signature(s) absent from the base.`
      );
    }
  },
  {
    id: "R8-no-regression",
    evaluate: (ctx) => {
      const allPass = ctx.base.passed === ctx.base.total && ctx.pr.passed === ctx.pr.total;
      const prClean = ctx.pr.failed === 0;
      const satisfied = allPass || (prClean && ctx.base.failed > 0);
      record(
        ctx,
        "R8-no-regression",
        satisfied ? "satisfied" : "not_satisfied",
        allPass
          ? "both revisions passed every repetition"
          : prClean && ctx.base.failed > 0
            ? `the PR passed all ${ctx.pr.total} repetitions while the base failed ${ctx.base.failed}/${ctx.base.total}; the PR introduces no failure`
            : `base ${ctx.base.passed}/${ctx.base.total} passed, PR ${ctx.pr.passed}/${ctx.pr.total} passed`
      );
      if (!satisfied) {
        return null;
      }
      if (prClean && ctx.base.failed > 0) {
        ctx.uncertainties.push(
          "The base failures were not reproduced on the PR. That is consistent with a fix, but this run does not prove the PR fixed them."
        );
      }
      return decide(
        "no_regression",
        allPass
          ? `No regression: both revisions passed all ${ctx.base.total} repetitions under equivalent conditions.`
          : `No regression: the PR passed all ${ctx.pr.total} repetitions and showed none of the base revision's ${ctx.base.failed} failure(s).`
      );
    }
  },
  {
    id: "R9-conclusive-pattern",
    evaluate: (ctx) => {
      const disjoint = ctx.base.failed > 0 && ctx.pr.failed > 0 && ctx.base.failureSignatureIds.length > 0;
      record(
        ctx,
        "R9-conclusive-pattern",
        disjoint ? "satisfied" : "not_satisfied",
        disjoint
          ? `both revisions fail but neither matches a rule: base=${ctx.base.failureSignatureIds.length} signature(s), PR=${ctx.pr.failureSignatureIds.length} signature(s)`
          : "no remaining failing pattern to explain"
      );
      if (!disjoint) {
        return null;
      }
      ctx.uncertainties.push(
        "Both revisions fail, but with failure sets that match no rule: the evidence is contradictory rather than diagnostic."
      );
      return decide(
        "inconclusive",
        "Inconclusive: both revisions fail, but not with comparable failure signatures, so no rule supports attributing the failure to the PR."
      );
    }
  }
];

export function diagnose(evidence: InvestigationEvidence): InvestigationDiagnosis {
  if (!evidence.request || evidence.request.repository.trim() === "") {
    throw new DiagnosisInputError("evidence.request.repository is required");
  }
  const base = summarizeRevision("base", evidence.runs);
  const pr = summarizeRevision("pr", evidence.runs);
  const ctx: Ctx = { evidence, base, pr, rules: [], uncertainties: [] };
  for (const rule of RULES) {
    const decision = rule.evaluate(ctx);
    if (decision) {
      return decision(ctx);
    }
  }
  ctx.uncertainties.push("No classification rule matched the observed evidence.");
  return decide(
    "inconclusive",
    "Inconclusive: the evidence did not satisfy any classification rule."
  )(ctx);
}

/** Identifies the classifier version, so a capsule records which rules produced its diagnosis. */
export const DIAGNOSIS_ENGINE_ID = "gatekeeper.diagnosis-engine/1";
export const DIAGNOSIS_RULE_IDS: readonly string[] = RULES.map((rule) => rule.id);

/** Body of a candidate capsule, used by the builder and the verifier. */
export function deriveInvestigationId(parts: {
  readonly repository: string;
  readonly baseSha: string;
  readonly prSha: string;
  readonly profileId: string;
  readonly createdAt: string;
}): string {
  return sha256Hex(
    [
      CAPSULE_SCHEMA_VERSION,
      parts.repository,
      parts.baseSha,
      parts.prSha,
      parts.profileId,
      parts.createdAt
    ].join("\n")
  ).slice(0, 32);
}
