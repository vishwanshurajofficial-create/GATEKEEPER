// Deterministic simulated adapter. Every result it returns is SIMULATED: it runs no tests,
// no Docker and no CI runner. It exists to exercise the investigation engine reproducibly.
import type {
  Clock,
  ExecutionEnvironment,
  RawFailure,
  RevisionRole,
  TestRunOutcome
} from "../domain.js";
import { AdapterContractError, type ExecutionAdapter, type ExecutionRequest, type ExecutionResult } from "./adapter.js";

export interface ScriptedRun {
  readonly outcome: TestRunOutcome;
  readonly exitCode?: number | null;
  readonly failures?: readonly RawFailure[];
  readonly log?: string;
  readonly durationMs?: number;
}

export interface SimulatedScenario {
  readonly id: string;
  readonly description: string;
  readonly baseEnvironment: ExecutionEnvironment;
  readonly prEnvironment: ExecutionEnvironment;
  readonly base: readonly ScriptedRun[];
  readonly pr: readonly ScriptedRun[];
  /** When set, the adapter fails on this role instead of returning a result. */
  readonly failOnRole?: RevisionRole;
}

const DEFAULT_DURATION_MS = 1000;

export class SimulatedExecutionAdapter implements ExecutionAdapter {
  readonly adapterId: string;
  readonly executionMode = "simulated" as const;

  constructor(
    private readonly scenario: SimulatedScenario,
    private readonly clock: Clock
  ) {
    this.adapterId = `simulated:${scenario.id}`;
  }

  async describeEnvironment(request: ExecutionRequest): Promise<ExecutionEnvironment> {
    this.assertNotFailing(request);
    return request.role === "base" ? this.scenario.baseEnvironment : this.scenario.prEnvironment;
  }

  async execute(request: ExecutionRequest): Promise<ExecutionResult> {
    this.assertNotFailing(request);
    const script = request.role === "base" ? this.scenario.base : this.scenario.pr;
    if (request.repetition < 1 || request.repetition > script.length) {
      throw new AdapterContractError(
        `scenario ${this.scenario.id} scripts ${script.length} ${request.role} run(s) but repetition ${request.repetition} was requested; the profile repetition count must match the fixture`
      );
    }
    const run = script[request.repetition - 1]!;
    const durationMs = run.durationMs ?? DEFAULT_DURATION_MS;
    // Offsets are rounded so float drift can never leak into a capsule timestamp.
    const startedAt = this.clock.at(Math.round((request.repetition - 1) * 10_000 + (request.role === "base" ? 0 : 5_000)));
    const finishedAt = new Date(Date.parse(startedAt) + durationMs).toISOString();
    return {
      executionMode: "simulated",
      environment: await this.describeEnvironment(request),
      startedAt,
      finishedAt,
      durationMs,
      exitCode: run.exitCode ?? (run.outcome === "passed" ? 0 : 1),
      outcome: run.outcome,
      rawFailures: run.failures ?? [],
      rawLog: run.log ?? `[SIMULATED] ${this.scenario.id} ${request.role} repetition ${request.repetition}`
    };
  }

  private assertNotFailing(request: ExecutionRequest): void {
    if (this.scenario.failOnRole === request.role) {
      throw new AdapterContractError(`scenario ${this.scenario.id} is configured to fail on the ${request.role} revision`);
    }
  }
}

export function createSimulatedAdapter(scenario: SimulatedScenario, clock: Clock): ExecutionAdapter {
  return new SimulatedExecutionAdapter(scenario, clock);
}
