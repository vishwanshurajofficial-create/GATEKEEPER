import { gatewayModel, OmegaRuntime, ProviderRegistry, SkillRegistry, ToolRegistry, type AgentSpec } from "@future-agi/omega-core";
import agentJson from "./omega.agent.json" with { type: "json" };
import { gatekeeperTools } from "./tools.js";
import { scaffoldSkills } from "./skills.js";

import { isDirectExecution } from "./src/cli-support.js";

const agent = agentJson as AgentSpec;

/** The runtime this quickstart demonstrates; exported so a test can assert the wiring without a model call. */
export function buildQuickstartRuntime(): OmegaRuntime {
  // Reads OMEGA_MODEL_BASE_URL, OMEGA_MODEL and OMEGA_MODEL_API_KEY. With none set it targets a
  // placeholder host instead of answering locally, so a missing credential fails rather than echoing.
  const providers = new ProviderRegistry().register(gatewayModel());
  const tools = new ToolRegistry();
  for (const tool of gatekeeperTools) {
    tools.register(tool);
  }
  // The spec's skills are registered too: a spec that declares a skill nothing registers is blocked
  // by the agent contract, so the generated app must supply every capability its own spec names.
  const skills = new SkillRegistry();
  for (const skill of scaffoldSkills) {
    skills.register(skill);
  }
  return new OmegaRuntime({ providers, tools, skills });
}

if (isDirectExecution(import.meta.url)) {
  const output = await buildQuickstartRuntime().run(agent, {
    input: "hello from gatekeeper",
    sessionId: "init-session",
    userId: "local-user",
    workspaceId: "local-workspace"
  });

  console.log(output.content);
  console.error("Next: omega dev opens Studio, where you can run this agent and see each step.");
}
