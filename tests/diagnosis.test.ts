import { describe, expect, it } from "vitest";
import { diagnose, summarizeRevision } from "../src/diagnosis.js";
import type { InvestigationEvidence, TestRun } from "../src/domain.js";

const ENV = { os: "macOS 15.0", arch: "arm64", runtime: "node 22.15.0", ciProvider: null, container: null };

function run(
  role: "base" | "pr",
  repetition: number,
  outcome: TestRun["outcome"],
  failures: { testId: string; message: string; errorType?: string | null }[] = []
): TestRun {
  return {
    runId: `${role}-r${repetition}`,
    role,
    commitSha: role === "base" ? "aaaaaaa1" : "bbbbbbb2",
    repetition,
    profileId: "p",
    argv: ["npx", "vitest", "run"],
    environment: ENV,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    durationMs: 1000,
    exitCode: outcome === "passed" ? 0 : 1,
    outcome,
    // A signature id must not depend on which revision produced it: that is the whole point of identity.
    failureSignatures: failures.map((failure, index) => ({
      id: `${failure.testId}-${index}`.replace(/[^a-z0-9]/gi, "").padEnd(8, "0"),
      testId: failure.testId,
      errorType: failure.errorType ?? "Error",
      message: failure.message
    })),
    artifacts: [],
    executionMode: "simulated"
  };
}

function evidence(runs: TestRun[], equivalent = true, differences: string[] = []): InvestigationEvidence {
  return {
    investigationId: "inv-1",
    request: {
      repository: "repo",
      title: "t",
      baseCommit: { repository: "repo", sha: "aaaaaaa1", ref: "main" },
      prCommit: { repository: "repo", sha: "bbbbbbb2", ref: "pr" },
      profile: {
        profileId: "p",
        language: "typescript",
        testRunner: "vitest",
        argv: ["npx", "vitest", "run"],
        repetitions: 2,
        timeoutSeconds: 60,
        container: null
      }
    },
    executionMode: "simulated",
    adapterId: "test",
    runs,
    environment: { base: ENV, pr: ENV, comparison: { equivalent, differences } },
    executionSkipped: false,
    skipReason: null,
    clockKind: "simulated-fixed",
    clockOrigin: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z"
  };
}

const NEW_FAILURE = [{ testId: "a.test.ts > a > works", message: "expected 1 to be 2" }];
const OLD_FAILURE = [{ testId: "b.test.ts > b > loads", message: "ENOENT: missing table" }];

describe("deterministic diagnosis engine", () => {
  it("classifies a consistent base pass / PR failure as pr_regression", () => {
    const result = diagnose(
      evidence([run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "failed", NEW_FAILURE), run("pr", 2, "failed", NEW_FAILURE)])
    );
    expect(result.classification).toBe("pr_regression");
    expect(result.base.passed).toBe(2);
    expect(result.pr.failed).toBe(2);
  });

  it("classifies the same failure on both revisions as preexisting_failure", () => {
    const result = diagnose(
      evidence([run("base", 1, "failed", OLD_FAILURE), run("base", 2, "failed", OLD_FAILURE), run("pr", 1, "failed", OLD_FAILURE), run("pr", 2, "failed", OLD_FAILURE)])
    );
    expect(result.classification).toBe("preexisting_failure");
  });

  it("classifies an unstable base as intermittent", () => {
    const result = diagnose(
      evidence([run("base", 1, "passed"), run("base", 2, "failed", OLD_FAILURE), run("pr", 1, "failed", OLD_FAILURE), run("pr", 2, "failed", OLD_FAILURE)])
    );
    expect(result.classification).toBe("intermittent");
    expect(result.uncertainties.join(" ")).toContain("disagreed");
  });

  it("classifies an unstable PR as intermittent", () => {
    const result = diagnose(
      evidence([run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "failed", NEW_FAILURE), run("pr", 2, "passed")])
    );
    expect(result.classification).toBe("intermittent");
  });

  it("detects unstable failure signatures even with a consistent failure outcome", () => {
    const result = diagnose(
      evidence([
        run("base", 1, "passed"),
        run("base", 2, "passed"),
        run("pr", 1, "failed", NEW_FAILURE),
        run("pr", 2, "failed", OLD_FAILURE)
      ])
    );
    expect(result.classification).toBe("intermittent");
    expect(result.pr.distinctFailureSets).toHaveLength(2);
  });

  it("refuses to call a difference causal when environments differ", () => {
    const result = diagnose(
      evidence(
        [run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "failed", NEW_FAILURE), run("pr", 2, "failed", NEW_FAILURE)],
        false,
        ["container.digest: base=\"sha256:aa\" pr=null"]
      )
    );
    expect(result.classification).toBe("environment_mismatch");
    expect(result.rules.find((rule) => rule.rule === "R2-environment-equivalence")?.verdict).toBe("satisfied");
  });

  it("treats an incomplete run as missing evidence, never as a pass", () => {
    const result = diagnose(
      evidence([run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "incomplete"), run("pr", 2, "failed", NEW_FAILURE)])
    );
    expect(result.classification).toBe("inconclusive");
    expect(result.pr.incomplete).toBe(1);
    expect(result.pr.complete).toBe(false);
  });

  it("treats a failed run with no signature as contradictory evidence", () => {
    const result = diagnose(
      evidence([run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "failed", []), run("pr", 2, "failed", NEW_FAILURE)])
    );
    expect(result.classification).toBe("inconclusive");
    expect(result.uncertainties.some((text) => text.includes("contradictory"))).toBe(true);
  });

  it("classifies two clean revisions as no_regression", () => {
    const result = diagnose(evidence([run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "passed"), run("pr", 2, "passed")]));
    expect(result.classification).toBe("no_regression");
  });

  it("reports no_regression, with an uncertainty, when the PR is clean and the base failed", () => {
    const result = diagnose(
      evidence([run("base", 1, "failed", OLD_FAILURE), run("base", 2, "failed", OLD_FAILURE), run("pr", 1, "passed"), run("pr", 2, "passed")])
    );
    expect(result.classification).toBe("no_regression");
    expect(result.uncertainties.some((text) => text.includes("does not prove"))).toBe(true);
  });

  it("does not claim causation from a single pass and a single failure", () => {
    const result = diagnose(evidence([run("base", 1, "passed"), run("pr", 1, "failed", NEW_FAILURE)]));
    expect(result.classification).not.toBe("pr_regression");
  });

  it("is deterministic and never invents a confidence figure", () => {
    const input = evidence([run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "failed", NEW_FAILURE), run("pr", 2, "failed", NEW_FAILURE)]);
    const a = diagnose(input);
    const b = diagnose(input);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toMatch(/confidence|%/i);
  });

  it("explains the observations behind the verdict", () => {
    const result = diagnose(
      evidence([run("base", 1, "passed"), run("base", 2, "passed"), run("pr", 1, "failed", NEW_FAILURE), run("pr", 2, "failed", NEW_FAILURE)])
    );
    expect(result.rules.length).toBeGreaterThanOrEqual(3);
    expect(result.rules.map((rule) => rule.rule)).toEqual(
      expect.arrayContaining(["R2-environment-equivalence", "R1-no-execution", "R3-complete-repetitions", "R7-pr-regression"])
    );
    const noExecution = result.rules.find((rule) => rule.rule === "R1-no-execution");
    expect(noExecution?.detail).toContain("both revisions have runs recorded");
    const regression = result.rules.find((rule) => rule.rule === "R7-pr-regression");
    expect(regression?.verdict).toBe("satisfied");
    expect(result.summary).toContain("PR regression");
  });

  it("summarizes a revision only from its own runs", () => {
    const summary = summarizeRevision("base", [run("base", 1, "passed"), run("pr", 1, "failed", NEW_FAILURE)]);
    expect(summary.total).toBe(1);
    expect(summary.passed).toBe(1);
    expect(summary.failed).toBe(0);
  });
});
