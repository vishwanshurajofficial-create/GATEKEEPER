#!/usr/bin/env node
// Developer entry point: run a deterministic simulated investigation, or verify a capsule.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildReplayCapsule, serializeCapsule, verifyReplayCapsule } from "../src/capsule.js";
import { DEFAULT_SCENARIO_ID, isDirectExecution } from "../src/cli-support.js";
import { buildInvestigationId, runInvestigation } from "../src/orchestrator.js";
import { renderInvestigation, renderVerification } from "../src/render.js";
import { SCENARIOS, getScenario } from "../src/execution/scenarios.js";
import { createSimulatedAdapter } from "../src/execution/simulated.js";
import { requestForScenario } from "../src/scenario-request.js";
import { fixedClock, type InvestigationRequest } from "../src/domain.js";
import { ValidationError } from "../src/validate.js";

/** Simulated runs use a fixed clock so the same scenario always seals to the same capsule. */
export const SIMULATED_CLOCK_ORIGIN = "2026-01-01T00:00:00.000Z";

export interface InvestigationRunResult {
  readonly capsulePath: string;
  readonly digest: string;
  readonly classification: string;
  readonly report: string;
}

/**
 * Runs one simulated investigation end to end and writes its Replay Capsule.
 * `request` defaults to the scenario-derived request; tests pass a mutated copy.
 */
export async function investigateSimulated(options: {
  scenarioId: string;
  outDir: string;
  request?: InvestigationRequest;
}): Promise<InvestigationRunResult> {
  const scenario = getScenario(options.scenarioId);
  const clock = fixedClock(SIMULATED_CLOCK_ORIGIN);
  const request = options.request ?? requestForScenario(scenario);
  const investigationId = buildInvestigationId({
    repository: request.repository,
    baseSha: request.baseCommit.sha,
    prSha: request.prCommit.sha,
    profileId: request.profile.profileId,
    createdAt: clock.at(0)
  });
  const { evidence, diagnosis } = await runInvestigation(request, {
    adapter: createSimulatedAdapter(scenario, clock),
    clock,
    investigationId
  });
  const capsule = buildReplayCapsule(evidence, diagnosis);
  mkdirSync(options.outDir, { recursive: true });
  const capsulePath = join(options.outDir, `${capsule.capsuleId}.json`);
  writeFileSync(capsulePath, serializeCapsule(capsule), "utf8");
  return {
    capsulePath,
    digest: capsule.integrity.digest,
    classification: diagnosis.classification,
    report: renderInvestigation(evidence, diagnosis, capsule, capsulePath)
  };
}

const USAGE = [
  "Usage:",
  "  npm run investigate -- [--scenario <id>] [--out <dir>]",
  "  npm run investigate -- verify <capsule.json>",
  "  npm run investigate -- scenarios",
  "",
  "Every run is SIMULATED: no test suite, Docker container or CI runner is executed.",
  `Scenarios: ${Object.keys(SCENARIOS).join(", ")}`
].join("\n");

interface Args {
  command: "investigate" | "verify" | "scenarios";
  scenarioId: string;
  outDir: string;
  capsulePath: string | null;
  error: string | null;
}

export function parseArgs(argv: readonly string[]): Args {
  const args: Args = {
    command: "investigate",
    scenarioId: DEFAULT_SCENARIO_ID,
    outDir: ".gatekeeper/capsules",
    capsulePath: null,
    error: null
  };
  const rest = [...argv];
  if (rest[0] === "verify") {
    args.command = "verify";
    args.capsulePath = rest[1] ?? null;
    if (!args.capsulePath) {
      args.error = "verify requires a capsule path";
    }
    return args;
  }
  if (rest[0] === "scenarios") {
    args.command = "scenarios";
    return args;
  }
  while (rest.length > 0) {
    const flag = rest.shift();
    const value = rest.shift();
    if (flag !== "--scenario" && flag !== "--out") {
      args.error = `unknown argument '${flag}'`;
      return args;
    }
    if (value === undefined) {
      args.error = `missing value for ${flag}`;
      return args;
    }
    if (flag === "--scenario") {
      args.scenarioId = value;
    } else {
      args.outDir = value;
    }
  }
  return args;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  if (args.error !== null) {
    process.stderr.write(`${args.error}\n\n${USAGE}\n`);
    return 2;
  }
  if (args.command === "scenarios") {
    process.stdout.write(
      Object.values(SCENARIOS)
        .map((scenario) => `${scenario.id.padEnd(24)}${scenario.description}\n`)
        .join("")
    );
    return 0;
  }
  if (args.command === "verify") {
    const path = resolve(args.capsulePath ?? "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      process.stderr.write(`cannot read capsule ${path}: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    const verification = verifyReplayCapsule(parsed);
    process.stdout.write(renderVerification(path, verification));
    return verification.valid ? 0 : 1;
  }
  try {
    const run = await investigateSimulated({ scenarioId: args.scenarioId, outDir: args.outDir });
    process.stdout.write(run.report);
    return 0;
  } catch (error) {
    if (error instanceof ValidationError) {
      process.stderr.write(`invalid request: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (isDirectExecution(import.meta.url)) {
  process.exitCode = await main();
}
