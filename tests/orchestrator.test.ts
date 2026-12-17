import { describe, expect, it } from "vitest";
import { runInvestigation } from "../src/orchestrator.js";
import { createSimulatedAdapter } from "../src/execution/simulated.js";
import { SCENARIOS, getScenario, SIMULATED_ENVIRONMENT } from "../src/execution/scenarios.js";
import { requestForScenario } from "../src/scenario-request.js";
import { AdapterContractError, type ExecutionAdapter, type ExecutionRequest, type ExecutionResult } from "../src/execution/adapter.js";
import { fixedClock } from "../src/domain.js";

const clock = fixedClock("2026-01-01T00:00:00.000Z");

function deps(scenarioId: string, adapter?: ExecutionAdapter) {
  const scenario = getScenario(scenarioId);
  return {
    adapter: adapter ?? createSimulatedAdapter(scenario, clock),
    clock,
    investigationId: "inv-test"
  };
}

describe("investigation orchestrator", () => {
  it.each([
    ["pr-regression", "pr_regression"],
    ["preexisting-failure", "preexisting_failure"],
    ["intermittent-base", "intermittent"],
    ["intermittent-pr", "intermittent"],
    ["environment-mismatch", "environment_mismatch"],
    ["incomplete-evidence", "inconclusive"],
    ["contradictory-evidence", "inconclusive"],
    ["no-regression", "no_regression"],
    ["base-fixed-by-pr", "no_regression"]
  ])("classifies the %s scenario as %s", async (scenarioId, expected) => {
    const { evidence, diagnosis } = await runInvestigation(requestForScenario(getScenario(scenarioId)), deps(scenarioId));
    expect(diagnosis.classification).toBe(expected);
    expect(evidence.investigationId).toBe("inv-test");
  });

  it("executes the same command against both revisions with the requested repetition count", async () => {
    const request = requestForScenario(getScenario("pr-regression"));
    const { evidence } = await runInvestigation(request, deps("pr-regression"));
    const perRole = (role: string) => evidence.runs.filter((run) => run.role === role);
    expect(perRole("base")).toHaveLength(request.profile.repetitions);
    expect(perRole("pr")).toHaveLength(request.profile.repetitions);
    for (const run of evidence.runs) {
      expect(run.argv).toEqual(request.profile.argv);
      expect(run.commitSha).toBe(run.role === "base" ? request.baseCommit.sha : request.prCommit.sha);
      expect(run.environment).toEqual(SIMULATED_ENVIRONMENT);
      expect(run.failureSignatures).toEqual([...run.failureSignatures].sort((a, b) => a.id.localeCompare(b.id)));
    }
  });

  it("withholds execution entirely when the environments are not equivalent", async () => {
    const executed: ExecutionRequest[] = [];
    const scenario = getScenario("pr-regression");
    const spy: ExecutionAdapter = {
      adapterId: "spy",
      executionMode: "simulated",
      describeEnvironment: async () => SIMULATED_ENVIRONMENT,
      execute: async (request) => {
        executed.push(request);
        return sceneResult(request);
      }
    };
    const request = requestForScenario(scenario);
    // The PR environment differs from the base environment by a container digest.
    const mismatched: ExecutionAdapter = {
      ...spy,
      describeEnvironment: async (entry) =>
        entry.role === "base"
          ? { ...SIMULATED_ENVIRONMENT, container: { reference: "node:22", digest: "sha256:" + "a".repeat(64) } }
          : SIMULATED_ENVIRONMENT
    };
    const { evidence, diagnosis } = await runInvestigation(request, { adapter: mismatched, clock, investigationId: "inv-mismatch" });
    expect(executed).toHaveLength(0);
    expect(evidence.executionSkipped).toBe(true);
    expect(evidence.runs).toHaveLength(0);
    expect(diagnosis.classification).toBe("environment_mismatch");
    expect(diagnosis.summary).toContain("not a valid counterfactual");
  });

  it("records a throwing adapter as an error run instead of dropping it", async () => {
    const scenario = SCENARIOS["pr-regression"]!;
    const throwing: ExecutionAdapter = {
      adapterId: "throwing",
      executionMode: "simulated",
      describeEnvironment: async () => SIMULATED_ENVIRONMENT,
      execute: async () => {
        throw new AdapterContractError("runner crashed");
      }
    };
    const { evidence, diagnosis } = await runInvestigation(requestForScenario(scenario), {
      adapter: throwing,
      clock,
      investigationId: "inv-throw"
    });
    const total = scenario.base.length + scenario.pr.length;
    expect(evidence.runs).toHaveLength(total);
    expect(evidence.runs.every((run) => run.outcome === "error" && run.exitCode === null)).toBe(true);
    expect(diagnosis.classification).toBe("inconclusive");
  });

  it("rejects an invalid request before any execution", async () => {
    let described = 0;
    const adapter: ExecutionAdapter = {
      adapterId: "counting",
      executionMode: "simulated",
      describeEnvironment: async () => {
        described += 1;
        return SIMULATED_ENVIRONMENT;
      },
      execute: async () => {
        throw new Error("must not run");
      }
    };
    await expect(
      runInvestigation({ repository: "org/repo" }, { adapter, clock, investigationId: "inv-bad" })
    ).rejects.toThrow(/must be an object|must be a non-empty string/);
    expect(described).toBe(0);
  });

  it("produces identical evidence and diagnosis for repeated runs of one scenario", async () => {
    const first = await runInvestigation(requestForScenario(getScenario("pr-regression")), deps("pr-regression"));
    const second = await runInvestigation(requestForScenario(getScenario("pr-regression")), deps("pr-regression"));
    expect(JSON.stringify(first.evidence)).toBe(JSON.stringify(second.evidence));
    expect(JSON.stringify(first.diagnosis)).toBe(JSON.stringify(second.diagnosis));
  });

  it("never lets a simulated adapter claim a real environment", async () => {
    const { evidence } = await runInvestigation(requestForScenario(getScenario("no-regression")), deps("no-regression"));
    expect(evidence.executionMode).toBe("simulated");
    expect(evidence.adapterId.startsWith("simulated:")).toBe(true);
    expect(evidence.runs.every((run) => run.executionMode === "simulated")).toBe(true);
  });
});

function sceneResult(request: ExecutionRequest): ExecutionResult {
  return {
    executionMode: "simulated",
    environment: SIMULATED_ENVIRONMENT,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    durationMs: 1000,
    exitCode: 0,
    outcome: "passed",
    rawFailures: [],
    rawLog: `spy ${request.role} ${request.repetition}`
  };
}
