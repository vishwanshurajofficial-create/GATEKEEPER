// Small helpers the CLI needs and tests reuse.
import { pathToFileURL } from "node:url";

export function isDirectExecution(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return moduleUrl === pathToFileURL(entry).href;
}

/** The default scenario the CLI runs with no arguments. */
export const DEFAULT_SCENARIO_ID = "pr-regression";

export function detectBuiltinScenario(value: string | undefined): string {
  return value && value.trim() !== "" ? value : DEFAULT_SCENARIO_ID;
}
