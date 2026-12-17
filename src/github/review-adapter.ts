// A deliberately inert adapter. It lets the engine show what it *would* run and refuses to run it.
import type { ExecutionAdapter, ExecutionRequest, ExecutionResult } from "../execution/adapter.js";
import { AdapterContractError } from "../execution/adapter.js";
import type { ExecutionEnvironment } from "../domain.js";

/**
 * Why this exists: the GitHub CLI must be able to show the InvestigationRequest the engine would
 * receive, without executing anything. Returning fabricated runs would be a silent fallback to
 * simulation, so every execution attempt throws instead.
 */
export class ReviewOnlyAdapter implements ExecutionAdapter {
  readonly adapterId = "review-only:no-execution";
  readonly executionMode = "real" as const;

  async describeEnvironment(_request: ExecutionRequest): Promise<ExecutionEnvironment> {
    return {
      os: "unknown",
      arch: "unknown",
      runtime: "none",
      ciProvider: null,
      container: null
    };
  }

  async execute(request: ExecutionRequest): Promise<ExecutionResult> {
    throw new AdapterContractError(
      `the review-only adapter refuses to execute the ${request.role} revision; supply a verified Docker image digest to execute`
    );
  }
}
