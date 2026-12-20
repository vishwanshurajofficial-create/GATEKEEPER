// Offline proof that OmegaRuntime dispatches a registered GATEKEEPER tool and feeds its real
// result back to the model, through the durable stack and a persistent store.
//
// The provider below is a DETERMINISTIC OFFLINE TEST PROVIDER, not a live autonomous model. It
// makes no network call and reads no credential. Every value it reports was produced by the real
// tool handler; the only thing it decides is *which* tool to call next.
//
//   npx tsx scripts/omega-offline-orchestration.ts
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DurableRunController,
  DurableRunWorker,
  FileDurableRunStore,
  OmegaRuntime,
  ProviderRegistry,
  SkillRegistry,
  ToolRegistry,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ToolCall
} from "@future-agi/omega-core";

import { isDirectExecution } from "../src/cli-support.js";
import { gatekeeperAgent } from "../worker.js";
import { gatekeeperTools } from "../tools.js";
import { scaffoldSkills } from "../skills.js";

/** One request the provider saw, recorded for the trace. */
interface Turn {
  readonly n: number;
  readonly toolNamesOffered: readonly string[];
  readonly toolCallsRequested: readonly { name: string; arguments: unknown }[];
  readonly answered: boolean;
}
const turns: Turn[] = [];

/** Capsules the real `list_capsules` handler reported, remembered across turns. */
let listedCapsuleCount: number | undefined;

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The assistant's text from a run output envelope, when it has one. */
function extractAnswer(output: unknown): string | undefined {
  if (typeof output !== "object" || output === null) return undefined;
  const content = (output as { content?: unknown }).content;
  return typeof content === "string" ? content : undefined;
}

/** The JSON payload of the most recent tool-role message, exactly as the runtime wrote it. */
function lastToolPayload(request: ModelRequest): Record<string, unknown> | undefined {
  for (let i = request.messages.length - 1; i >= 0; i -= 1) {
    const message = request.messages[i];
    if (message.role !== "tool") continue;
    const text = typeof message.content === "string" ? message.content : "";
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Deterministic offline test provider.
 *
 * Turn 1: ask for `list_capsules`. Turn 2: ask to read the first capsule's evidence. Turn 3: answer
 * using only what the tools returned. If a tool result never arrives, it answers with that fact
 * rather than inventing one.
 */
class DeterministicOfflineProvider implements ModelProvider {
  readonly id = "gateway";
  readonly supports = ["text"] as const;


  async generate(request: ModelRequest): Promise<ModelResponse> {
    const n = turns.length + 1;
    const offered = request.tools.map((t) => String(t.name));
    const payload = lastToolPayload(request);

    const record = (name: string, args: Record<string, string>): ModelResponse => {
      const toolCall = { id: `call_${n}`, name, arguments: args } as ToolCall;
      turns.push({ n, toolNamesOffered: offered, toolCallsRequested: [{ name, arguments: args }], answered: false });
      return { content: "", toolCalls: [toolCall] };
    };

    if (!payload) {
      return record("list_capsules", {});
    }

    // First tool turn: the listing.
    if (typeof payload.capsuleId !== "string") {
      const capsules = Array.isArray(payload.capsules) ? payload.capsules : [];
      listedCapsuleCount = capsules.length;
      const first = capsules[0] as { file?: string } | undefined;
      if (typeof first?.file === "string") {
        return record("read_incident_evidence", { capsule: first.file });
      }
    }

    const count = listedCapsuleCount ?? "unknown";
    const capsuleId = typeof payload.capsuleId === "string" ? payload.capsuleId : "none";
    const runs = Array.isArray(payload.runs) ? payload.runs.length : "unknown";
    const answer = `Offline deterministic run: list_capsules returned ${String(count)} capsules; the first capsule ${capsuleId} read back ${String(runs)} recorded runs.`;
    turns.push({ n, toolNamesOffered: offered, toolCallsRequested: [], answered: true });
    return { content: answer };
  }
}

async function main(): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "gk-orchestration-"));
  process.env.OMEGA_HOME = join(dir, "home");
  const storePath = join(dir, "runs.json");

  const tools = new ToolRegistry({ validateInput: true });
  for (const tool of gatekeeperTools) tools.register(tool);
  const skills = new SkillRegistry();
  for (const skill of scaffoldSkills) skills.register(skill);

  const provider = new DeterministicOfflineProvider();
  const providers = new ProviderRegistry().register(provider);
  const runtime = new OmegaRuntime({ providers, tools, skills });

  const store = new FileDurableRunStore(storePath);
  const controller = new DurableRunController({ runtime, store, maxRunDurationMs: 5 * 60 * 1000 });

  const submitted = await controller.submit(gatekeeperAgent, { input: "report the capsule corpus" });
  const worker = new DurableRunWorker({ controller, pollIntervalMs: 50, maxRuns: 1 });
  const runResult = await worker.run();
  const finished = await store.get(submitted.id);

  // The trace: only turns where the runtime actually offered tools count as dispatch evidence.
  const toolTurns = turns.filter((t) => t.toolCallsRequested.length > 0);
  const toolNames = toolTurns.flatMap((t) => t.toolCallsRequested.map((c) => c.name));

  const storeFiles = readdirSync(dir).filter((f) => f.startsWith("runs"));
  const plain = readFileSync(storePath, "latin1");
  const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8).padStart(4, "0");

  console.log(JSON.stringify({
    provider: "DeterministicOfflineProvider (deterministic offline test provider, not a live model)",
    networkUsed: false,
    credentialRead: false,
    runId: submitted.id,
    runStatusSubmitted: submitted.status,
    worker: { dispatched: runResult.dispatched, stoppedReason: runResult.stoppedReason },
    finalStatus: finished?.status,
    identityPreserved: finished?.id === submitted.id,
    checkpoints: finished?.checkpoints.length ?? 0,
    toolTrace: toolTurns.map((t) => ({ turn: t.n, offered: t.toolNamesOffered.length, called: t.toolCallsRequested })),
    toolsDispatched: toolNames,
    // The assistant's text, not the whole run output envelope.
    finalAnswerText: extractAnswer(finished?.output),
    listedCapsuleCount: listedCapsuleCount ?? null,
    store: {
      dir,
      path: storePath,
      files: storeFiles,
      plainFileIsJson: isJson(plain),
      keyPresent: existsSync(join(dir, "home", "store.key")),
      permissions: { dir: mode(dir), store: mode(storePath) }
    }
  }, null, 2));

  return finished?.status === "succeeded" && toolNames.length === 2 ? 0 : 1;
}

export { main as runOfflineOrchestration };

if (isDirectExecution(import.meta.url)) {
  main().then((code) => process.exit(code), (error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
