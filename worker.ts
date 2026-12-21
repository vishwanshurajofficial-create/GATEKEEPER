// GATEKEEPER durable worker over the Omega 1.0.1 SDK.
//
// The CLI worker (`omega worker`) cannot load project tools: it accepts only a store, a
// provider and a model. This entry point builds the same durable stack from the SDK and
// registers the real GATEKEEPER tools on its runtime, so a queued run executes them.
//
//   npx tsx worker.ts --task "..." --max-runs 1 --store .omega/runs.json --json
//
// Credentials come from the environment only, never from argv.
import { pathToFileURL } from "node:url";
import {
  DurableRunController,
  DurableRunWorker,
  FileDurableRunStore,
  OmegaRuntime,
  ProviderRegistry,
  SkillRegistry,
  ToolRegistry,
  gatewayModel,
  type AgentSpec,
  type ModelProvider,
  type RunInput
} from "@future-agi/omega-core";

import agentJson from "./omega.agent.json" with { type: "json" };
import { scaffoldSkills } from "./skills.js";
import { gatekeeperTools } from "./tools.js";

/** What a caller gets back: the assembled stack, nothing hidden. */
export interface GatekeeperWorkerStack {
  readonly runtime: OmegaRuntime;
  readonly controller: DurableRunController;
  readonly store: FileDurableRunStore;
  /** The very registry the runtime calls, so a caller can prove a tool body runs. */
  readonly tools: ToolRegistry;
  readonly toolNames: readonly string[];
}

export interface GatekeeperWorkerOptions {
  /** Path of the persistent run store file. Created `0600` inside a `0700` directory. */
  readonly storePath: string;
  /** Replaces the FreePi gateway provider. Deterministic tests pass their own. */
  readonly provider?: ModelProvider;
}

/**
 * Builds the runtime with the real tools, the durable store and the controller.
 *
 * The worker is a separate step on purpose: the same controller can queue and drain, which
 * keeps a submit and its drain inside one run-store implementation.
 */
export function createGatekeeperWorker(options: GatekeeperWorkerOptions): GatekeeperWorkerStack {
  const tools = new ToolRegistry({ validateInput: true });
  for (const tool of gatekeeperTools) tools.register(tool);

  const skills = new SkillRegistry();
  for (const skill of scaffoldSkills) skills.register(skill);

  const provider = options.provider ?? gatewayModel();
  const providers = new ProviderRegistry().register(provider);

  const runtime = new OmegaRuntime({ providers, tools, skills });
  const store = new FileDurableRunStore(options.storePath);
  const controller = new DurableRunController({ runtime, store, maxRunDurationMs: 30 * 60 * 1000 });

  return { runtime, controller, store, tools, toolNames: gatekeeperTools.map((t) => t.name) };
}

/** The agent the worker runs. Its declared tools are the registry's registered ones. */
export const gatekeeperAgent = agentJson as unknown as AgentSpec;

export interface CliOptions {
  readonly storePath: string;
  readonly task?: string;
  readonly maxRuns?: number;
  readonly idleTimeoutMs?: number;
  readonly recoverStaleAfterMs?: number;
  readonly json: boolean;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      values.set(arg.slice(2), next);
      i += 1;
    } else {
      flags.add(arg.slice(2));
    }
  }
  const storePath = values.get("store");
  if (!storePath) throw new Error("missing --store <path>");
  const num = (key: string): number | undefined => {
    const raw = values.get(key);
    if (raw === undefined) return undefined;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) throw new Error(`--${key} must be a number`);
    return parsed;
  };
  return {
    storePath,
    task: values.get("task"),
    maxRuns: num("max-runs"),
    idleTimeoutMs: num("idle-timeout-ms"),
    recoverStaleAfterMs: num("recover-stale-after-ms"),
    json: flags.has("json")
  };
}

async function main(provider?: ModelProvider): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const { controller, store, toolNames } = createGatekeeperWorker({ storePath: options.storePath, provider });

  let submitted: string | undefined;
  if (options.task) {
    const input: RunInput = { input: options.task };
    const record = await controller.submit(gatekeeperAgent, input, { reason: "queued by gatekeeper-worker" });
    submitted = record.id;
    if (!options.json) console.log(`queued run_id=${record.id}`);
  }

  const worker = new DurableRunWorker({
    controller,
    workerId: `gatekeeper-sdk-${process.pid}`,
    pollIntervalMs: 100,
    maxRuns: options.maxRuns,
    idleTimeoutMs: options.idleTimeoutMs,
    // A run left `running` by a dead worker is re-queued after this window. Omitted = no recovery.
    recoverStaleAfterMs: options.recoverStaleAfterMs
  });

  const result = await worker.run();

  const records = [];
  for (const record of result.runs) {
    records.push({
      id: record.id,
      status: record.status,
      error: record.error ?? "",
      checkpoints: record.checkpoints.length,
      startedAt: record.startedAt,
      endedAt: record.endedAt
    });
  }

  const summary = {
    workerId: result.workerId,
    submitted: submitted ?? null,
    dispatched: result.dispatched,
    stoppedReason: result.stoppedReason,
    idlePolls: result.idlePolls,
    startedAt: result.startedAt,
    endedAt: result.endedAt,
    durationMs: result.durationMs,
    tools: toolNames,
    runs: records
  };

  if (options.json) {
    console.log(JSON.stringify(summary));
  } else {
    console.log(
      `worker=${summary.workerId} dispatched=${summary.dispatched} stopped=${summary.stoppedReason} ` +
        `submitted=${summary.submitted ?? "none"}`
    );
    for (const record of records) {
      console.log(`  run ${record.id} status=${record.status} checkpoints=${record.checkpoints}`);
    }
  }

  // A queued run that did not reach `succeeded` is a failed cycle, not a silent one.
  const ok = records.every((record) => record.status === "succeeded");
  void store;
  return ok ? 0 : 1;
}

export { main as runWorkerCli };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(`fatal: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  );
}
