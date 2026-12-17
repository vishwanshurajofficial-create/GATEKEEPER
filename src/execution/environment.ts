// Environment equivalence. A counterfactual comparison is only valid when conditions match.
import type { EnvironmentComparison, ExecutionEnvironment, ExecutionProfile } from "../domain.js";

export function compareEnvironments(
  base: ExecutionEnvironment,
  pr: ExecutionEnvironment
): EnvironmentComparison {
  const differences: string[] = [];
  const pairs: readonly [string, string | null, string | null][] = [
    ["os", base.os, pr.os],
    ["arch", base.arch, pr.arch],
    ["runtime", base.runtime, pr.runtime],
    ["ciProvider", base.ciProvider, pr.ciProvider],
    ["container.reference", base.container?.reference ?? null, pr.container?.reference ?? null],
    ["container.digest", base.container?.digest ?? null, pr.container?.digest ?? null]
  ];
  for (const [field, left, right] of pairs) {
    if (left !== right) {
      differences.push(`${field}: base=${JSON.stringify(left)} pr=${JSON.stringify(right)}`);
    }
  }
  return { equivalent: differences.length === 0, differences };
}

/** The profile's declared container must be the container actually used, or the profile is unverifiable. */
export function verifyProfileEnvironment(
  profile: ExecutionProfile,
  environment: ExecutionEnvironment
): EnvironmentComparison {
  const differences: string[] = [];
  if (profile.container === null) {
    if (environment.container !== null) {
      differences.push(
        `profile.container is null but the environment used ${environment.container.reference}@${environment.container.digest}`
      );
    }
  } else if (environment.container === null) {
    differences.push(`profile.container declares ${profile.container.reference} but the environment ran the host`);
  } else if (environment.container.digest !== profile.container.digest) {
    differences.push(
      `profile.container.digest=${profile.container.digest} but the environment used ${environment.container.digest}`
    );
  }
  return { equivalent: differences.length === 0, differences };
}
