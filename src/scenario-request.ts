// Maps a simulated fixture onto a valid InvestigationRequest.
import type { InvestigationRequest } from "./domain.js";
import type { SimulatedScenario } from "./execution/simulated.js";

export const SIMULATED_REPOSITORY = "github.com/gatekeeper-example/simulated-shop";

const BASE_SHA = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
const PR_SHA = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c";

export function requestForScenario(scenario: SimulatedScenario): InvestigationRequest {
  const repetitions = Math.min(scenario.base.length, scenario.pr.length);
  return {
    repository: SIMULATED_REPOSITORY,
    title: `[SIMULATED] ${scenario.id}: ${scenario.description}`,
    baseCommit: { repository: SIMULATED_REPOSITORY, sha: BASE_SHA, ref: "refs/heads/main" },
    prCommit: { repository: SIMULATED_REPOSITORY, sha: PR_SHA, ref: "refs/pull/1/head" },
    profile: {
      profileId: `vitest-node22-host/${scenario.id}`,
      language: "typescript",
      testRunner: "vitest",
      argv: ["npx", "vitest", "run", "--reporter=json"],
      repetitions,
      timeoutSeconds: 120,
      // Simulated fixtures model a host execution profile: no container is used.
      container: null
    }
  };
}
