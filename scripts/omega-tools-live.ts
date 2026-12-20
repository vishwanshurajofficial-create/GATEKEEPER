// One bounded live orchestration test: does Omega actually invoke GATEKEEPER's real tools and
// receive their structured results? Exactly one model turn, one tool round.
//
// The credential is read from the environment or typed at a hidden prompt. It is never written,
// logged or passed as an argument, and is unset before exit.
import { createInterface } from "node:readline";

async function readHiddenKey(): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const rlAny = rl as unknown as { _writeToOutput?: (s: string) => void };
  rlAny._writeToOutput = (s: string) => {
    if (s.includes("\n")) process.stdout.write("\n");
  };
  const answer = await new Promise<string>((resolve) => rl.question("FreePi API key (input hidden): ", resolve));
  rl.close();
  return answer.trim();
}

const key = process.env.OMEGA_MODEL_API_KEY?.trim() || (await readHiddenKey());
if (!key) {
  console.error("fatal: empty key");
  process.exit(1);
}
process.env.OMEGA_MODEL_API_KEY = key;
process.env.OMEGA_MODEL_BASE_URL ??= "https://inference.freepi.ai/v1";
process.env.OMEGA_MODEL ??= "deepseek-v4.1-flash";

const { gatewayModel, OmegaRuntime, ProviderRegistry, SkillRegistry, ToolRegistry } = await import(
  "@future-agi/omega-core"
);
const agentJson = (await import("../omega.agent.json", { with: { type: "json" } })).default;
const { gatekeeperTools } = await import("../tools.js");
const { scaffoldSkills } = await import("../skills.js");

const tools = new ToolRegistry();
for (const tool of gatekeeperTools) tools.register(tool);
const skills = new SkillRegistry();
for (const skill of scaffoldSkills) skills.register(skill);

const providers = new ProviderRegistry().register(gatewayModel());
const runtime = new OmegaRuntime({ providers, tools, skills });

const started = Date.now();
let failed = false;
try {
  const output = await runtime.run(agentJson as never, {
    input:
      "Call the list_capsules tool exactly once, then call diagnose_evidence on the first capsule it returns. " +
      "Report the capsule id and the classification you received. Do not guess: use only tool results.",
    sessionId: `probe-${started}`,
    userId: "local-user",
    workspaceId: "local-workspace"
  });
  console.log("\n=== final content ===");
  console.log(output.content);
  console.log("\n=== duration ms ===", Date.now() - started);
} catch (error) {
  failed = true;
  console.error("\n=== PROBE FAILED ===");
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  delete process.env.OMEGA_MODEL_API_KEY;
  console.log("key unset");
}
process.exit(failed ? 1 : 0);
