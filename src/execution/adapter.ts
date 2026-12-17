// The execution seam. Mission 002 adds a Docker-backed implementation of this interface.
import type {
  CommitIdentity,
  ExecutionEnvironment,
  ExecutionMode,
  ExecutionProfile,
  RawFailure,
  RevisionRole
} from "../domain.js";

export interface ExecutionRequest {
  readonly role: RevisionRole;
  readonly commit: CommitIdentity;
  readonly profile: ExecutionProfile;
  readonly repetition: number;
}

export interface ExecutionResult {
  readonly executionMode: ExecutionMode;
  readonly environment: ExecutionEnvironment;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly outcome: "passed" | "failed" | "incomplete" | "error";
  readonly rawFailures: readonly RawFailure[];
  /** Unredacted command output. Redacted by the orchestrator before it reaches evidence. */
  readonly rawLog: string;
}

export interface ExecutionAdapter {
  readonly adapterId: string;
  readonly executionMode: ExecutionMode;
  /** Environment the adapter will provide. Used to verify equivalence before spending executions. */
  describeEnvironment(request: ExecutionRequest): Promise<ExecutionEnvironment>;
  execute(request: ExecutionRequest): Promise<ExecutionResult>;
}

/** Validates an adapter result against the domain rules the orchestrator relies on. */
export class AdapterContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdapterContractError";
  }
}
