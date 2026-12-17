// Named simulated fixtures. Each one models a comparison shape, not a real CI incident.
import type { ExecutionEnvironment, RawFailure } from "../domain.js";
import type { ScriptedRun, SimulatedScenario } from "./simulated.js";

export const SIMULATED_ENVIRONMENT: ExecutionEnvironment = {
  os: "macOS 15.0",
  arch: "arm64",
  runtime: "node 22.15.0",
  ciProvider: null,
  container: null
};

const DIGEST = "sha256:0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";

const basePass: ScriptedRun = { outcome: "passed", log: "[SIMULATED] base passed" };

function failing(failure: RawFailure, log?: string): ScriptedRun {
  return { outcome: "failed", failures: [failure], log: log ?? `[SIMULATED] ${failure.testId} failed` };
}

const FIXTURE_FAILURE: RawFailure = {
  testId: "src/cart/total.test.ts > total > rounds currency",
  errorType: "AssertionError",
  message: "expected 19.99 to be 1999"
};

const PREEXISTING_FAILURE: RawFailure = {
  testId: "src/tax/rate.test.ts > rate > loads jurisdiction table",
  errorType: "Error",
  message: "ENOENT: no such file or directory, open '/tmp/gatekeeper/tax-rates.json'"
};

const ALT_FAILURE: RawFailure = {
  testId: "src/checkout/flow.test.ts > checkout > submits order",
  errorType: "TimeoutError",
  message: "Test timed out after 5000ms"
};

export const SCENARIOS: Record<string, SimulatedScenario> = {
  "pr-regression": {
    id: "pr-regression",
    description: "Base passes; the PR fails every repetition with one new signature.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [basePass, basePass, basePass],
    pr: [failing(FIXTURE_FAILURE), failing(FIXTURE_FAILURE), failing(FIXTURE_FAILURE)]
  },
  "preexisting-failure": {
    id: "preexisting-failure",
    description: "Both revisions fail with the same signature on every repetition.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [failing(PREEXISTING_FAILURE), failing(PREEXISTING_FAILURE)],
    pr: [failing(PREEXISTING_FAILURE), failing(PREEXISTING_FAILURE)]
  },
  "intermittent-base": {
    id: "intermittent-base",
    description: "The base revision itself passes sometimes and fails sometimes.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [basePass, failing(ALT_FAILURE), basePass],
    pr: [failing(ALT_FAILURE), failing(ALT_FAILURE), failing(ALT_FAILURE)]
  },
  "intermittent-pr": {
    id: "intermittent-pr",
    description: "The PR revision is unstable while the base is stable.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [basePass, basePass, basePass],
    pr: [failing(ALT_FAILURE), basePass, failing(FIXTURE_FAILURE)]
  },
  "environment-mismatch": {
    id: "environment-mismatch",
    description: "Base runs a container digest, PR runs the host: not a valid counterfactual.",
    baseEnvironment: { ...SIMULATED_ENVIRONMENT, container: { reference: "node:22-bookworm", digest: DIGEST } },
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [basePass, basePass],
    pr: [failing(FIXTURE_FAILURE), failing(FIXTURE_FAILURE)]
  },
  "incomplete-evidence": {
    id: "incomplete-evidence",
    description: "One PR repetition errors out, so the evidence set is incomplete.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [basePass, basePass],
    pr: [{ outcome: "error", exitCode: null, log: "[SIMULATED] runner crashed before tests started" }, failing(FIXTURE_FAILURE)]
  },
  "contradictory-evidence": {
    id: "contradictory-evidence",
    description: "A run is marked failed but reports no failure, so there is nothing to compare.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [basePass, basePass],
    pr: [{ outcome: "failed", exitCode: 1, failures: [], log: "[SIMULATED] vitest exited 1 without a report" }, failing(FIXTURE_FAILURE)]
  },
  "no-regression": {
    id: "no-regression",
    description: "Both revisions pass every repetition.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [basePass, basePass, basePass],
    pr: [basePass, basePass, basePass]
  },
  "base-fixed-by-pr": {
    id: "base-fixed-by-pr",
    description: "Base fails consistently, PR passes consistently: no regression introduced.",
    baseEnvironment: SIMULATED_ENVIRONMENT,
    prEnvironment: SIMULATED_ENVIRONMENT,
    base: [failing(PREEXISTING_FAILURE), failing(PREEXISTING_FAILURE)],
    pr: [basePass, basePass]
  }
};

export function getScenario(id: string): SimulatedScenario {
  const scenario = SCENARIOS[id];
  if (!scenario) {
    throw new Error(`unknown simulated scenario '${id}'; available: ${Object.keys(SCENARIOS).join(", ")}`);
  }
  return scenario;
}
