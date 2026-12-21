// Non-inference wiring check: builds the exact runtime the live probe will use and confirms the
// agent spec is accepted with all real tools registered. Makes no model call and touches no key.
import {
  gatewayModel,
  OmegaRuntime,
  ProviderRegistry,
  SkillRegistry,
  ToolRegistry
} from "@future-agi/omega-core";
import agentJson from "../omega.agent.json" with { type: "json" };
import { isDirectExecution } from "../src/cli-support.js";
import { gatekeeperTools } from "../tools.js";
import { scaffoldSkills } from "../skills.js";

/** Declared tools the registry does not provide. A spec that names an unregistered tool is a broken contract. */
export function unregisteredTools(declared: readonly string[], registered: readonly string[]): readonly string[] {
  return declared.filter((name) => !registered.includes(name));
}

/** Builds the exact runtime the live probe uses, and reports whether spec and registry agree. */
export function checkWiring(): { runtime: OmegaRuntime; registered: readonly string[]; declared: readonly string[]; missing: readonly string[] } {
  const tools = new ToolRegistry();
  for (const tool of gatekeeperTools) tools.register(tool);

  const skills = new SkillRegistry();
  for (const skill of scaffoldSkills) skills.register(skill);

  const providers = new ProviderRegistry().register(gatewayModel());
  const runtime = new OmegaRuntime({ providers, tools, skills });

  const declared = (agentJson as { tools?: string[] }).tools ?? [];
  const registered = gatekeeperTools.map((t) => t.name);
  return { runtime, registered, declared, missing: unregisteredTools(declared, registered) };
}

if (isDirectExecution(import.meta.url)) {
  const { runtime, registered, declared, missing } = checkWiring();

  console.log("runtime constructed:", runtime instanceof OmegaRuntime);
  console.log("tools registered:", registered.length, "->", registered.join(", "));
  console.log("spec declares:", declared.length, "->", declared.join(", "));
  console.log("declared-but-unregistered:", missing.length === 0 ? "none" : missing.join(", "));

  if (missing.length > 0 || registered.length !== declared.length) {
    console.error("FAIL: spec and registry disagree");
    process.exit(1);
  }
  console.log("PASS: spec and registry agree; runtime accepts the wiring");
}
