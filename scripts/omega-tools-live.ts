// One bounded live orchestration test: does Omega actually invoke GATEKEEPER's real tools and
// receive their structured results? Exactly one model turn, one tool round.
//
// The credential is read from the environment or typed at a hidden prompt. It is never written,
// logged or passed as an argument, and is unset before exit.
import { createInterface } from "node:readline";

import { isDirectExecution } from "../src/cli-support.js";
import { scrubSecret } from "./omega-probe.js";

export const DEFAULT_BASE_URL = "https://inference.freepi.ai/v1";
export const DEFAULT_MODEL = "deepseek-v4.1-flash";
export const PROBE_INPUT =
  "Call the list_capsules tool exactly once, then call diagnose_evidence on the first capsule it returns. " +
  "Report the capsule id and the classification you received. Do not guess: use only tool results.";

export interface ProviderSettings {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

/** Settings this probe cannot run without, once the defaults have been applied. */
export function missingProviderSettings(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  return (["OMEGA_MODEL_BASE_URL", "OMEGA_MODEL", "OMEGA_MODEL_API_KEY"] as const).filter(
    (name) => (env[name] ?? "").trim().length === 0
  );
}

export interface HiddenPromptIo {
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
}

/** Reads the key without echoing it. Exported with injectable streams so both paths are testable. */
export function readHiddenKey(io: HiddenPromptIo = {}): Promise<string> {
  const output = io.output ?? process.stdout;
  const rl = createInterface({ input: io.input ?? process.stdin, output, terminal: true });
  const rlAny = rl as unknown as { _writeToOutput?: (s: string) => void };
  rlAny._writeToOutput = (s: string) => {
    if (s.includes("\n")) output.write("\n");
  };
  return new Promise<string>((resolve) => {
    let settled = false;
    const settle = (value: string): void => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    // A closed or piped stdin never answers `question`. Without this the top-level await never
    // settles and the process hangs instead of reporting an empty key. Closing also emits `close`,
    // so the first answer must win or the key would always arrive as empty.
    rl.once("close", () => settle(""));
    rl.question("FreePi API key (input hidden): ", (answer) => {
      settle(answer.trim());
      rl.close();
    });
  });
}

/** The environment wins over the prompt, so a piped key never waits on a TTY. */
export async function resolveApiKey(
  env: NodeJS.ProcessEnv = process.env,
  prompt: () => Promise<string> = readHiddenKey
): Promise<string> {
  const fromEnv = env.OMEGA_MODEL_API_KEY?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : (await prompt()).trim();
}

/** Applies the documented defaults in place and returns what the probe will actually use. */
export function applyProviderDefaults(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  env.OMEGA_MODEL_BASE_URL ??= DEFAULT_BASE_URL;
  env.OMEGA_MODEL ??= DEFAULT_MODEL;
  return env;
}

export interface Registerable<T> {
  register(item: T): unknown;
}

/** Registers GATEKEEPER's real tool implementations into any registry-shaped sink. */
export function registerGatekeeperTools<T>(registry: Registerable<T>, tools: readonly T[]): void {
  for (const tool of tools) registry.register(tool);
}

/** Same for the scaffold skills. */
export function registerScaffoldSkills<T>(registry: Registerable<T>, skills: readonly T[]): void {
  for (const skill of skills) registry.register(skill);
}

export interface ProbeRuntime {
  run(agent: unknown, options: { input: string; sessionId: string; userId: string; workspaceId: string }): Promise<{ content: string }>;
}

export interface ProbeTarget {
  readonly runtime: ProbeRuntime;
  readonly agent: unknown;
}

export interface ToolsLiveDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly promptForKey?: () => Promise<string>;
  /** The only seam that reaches a model; tests supply a deterministic double. */
  readonly buildRuntime?: (env: NodeJS.ProcessEnv) => Promise<ProbeTarget>;
  readonly log?: (line: string) => void;
  readonly logError?: (line: string) => void;
  readonly now?: () => number;
}

export async function defaultRuntime(env: NodeJS.ProcessEnv): Promise<ProbeTarget> {
  const { gatewayModel, OmegaRuntime, ProviderRegistry, SkillRegistry, ToolRegistry } = await import(
    "@future-agi/omega-core"
  );
  const agentJson = (await import("../omega.agent.json", { with: { type: "json" } })).default;
  const { gatekeeperTools } = await import("../tools.js");
  const { scaffoldSkills } = await import("../skills.js");

  const tools = new ToolRegistry();
  registerGatekeeperTools(tools, gatekeeperTools);
  const skills = new SkillRegistry();
  registerScaffoldSkills(skills, scaffoldSkills);

  const providers = new ProviderRegistry().register(gatewayModel());
  return { runtime: new OmegaRuntime({ providers, tools, skills }) as unknown as ProbeRuntime, agent: agentJson };
}

/**
 * Runs the single-turn probe and returns its exit code rather than exiting, so both the success and
 * the failure path are reachable from a test. The key is unset from `env` on every path.
 */
export async function runToolsLiveProbe(deps: ToolsLiveDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((line: string) => console.log(line));
  const logError = deps.logError ?? ((line: string) => console.error(line));
  const now = deps.now ?? Date.now;

  applyProviderDefaults(env);
  env.OMEGA_MODEL_API_KEY = await resolveApiKey(env, deps.promptForKey);

  if (missingProviderSettings(env).length > 0) {
    logError("fatal: empty key");
    delete env.OMEGA_MODEL_API_KEY;
    return 1;
  }

  const started = now();
  let failed = false;
  try {
    const target = await (deps.buildRuntime ?? defaultRuntime)(env);
    const output = await target.runtime.run(target.agent, {
      input: PROBE_INPUT,
      sessionId: `probe-${started}`,
      userId: "local-user",
      workspaceId: "local-workspace"
    });
    log("\n=== final content ===");
    log(scrubSecret(output.content, env.OMEGA_MODEL_API_KEY));
    log(`\n=== duration ms === ${now() - started}`);
  } catch (error) {
    failed = true;
    logError("\n=== PROBE FAILED ===");
    logError(scrubSecret(error instanceof Error ? error.message : String(error), env.OMEGA_MODEL_API_KEY));
  } finally {
    delete env.OMEGA_MODEL_API_KEY;
    log("key unset");
  }
  return failed ? 1 : 0;
}

if (isDirectExecution(import.meta.url)) {
  process.exit(await runToolsLiveProbe());
}
