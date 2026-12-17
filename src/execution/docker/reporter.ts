// Parses Vitest JSON reporter output into raw failures. Pure: no I/O, no clock.
import type { RawFailure } from "../../domain.js";

export interface ReporterParseResult {
  readonly failures: readonly RawFailure[];
  readonly testsPassed: number;
  readonly testsFailed: number;
  /** Set when the reporter output is absent or unparseable; the run is then not a test verdict. */
  readonly problem: string | null;
}

interface VitestAssertion {
  readonly fullName?: unknown;
  readonly status?: unknown;
  readonly failureMessages?: unknown;
}

export function parseVitestJson(stdout: string): ReporterParseResult {
  const trimmed = stdout.trim();
  if (trimmed === "") {
    return { failures: [], testsPassed: 0, testsFailed: 0, problem: "the test reporter produced no output" };
  }
  // The JSON reporter emits its report as a single line, but tooling noise can precede it and a
  // trailing summary can follow it when the default reporter is also enabled. Take the first
  // line that actually parses, rather than assuming the JSON spans the rest of stdout.
  // shortcut: single-line JSON only; upgrade to brace scanning if the reporter is reconfigured.
  let parsed: unknown = null;
  let found = false;
  for (const line of trimmed.split("\n")) {
    const candidate = line.trim();
    if (!candidate.startsWith("{")) {
      continue;
    }
    try {
      parsed = JSON.parse(candidate);
      found = true;
      break;
    } catch {
      // Not the report; keep looking.
    }
  }
  if (!found) {
    return {
      failures: [],
      testsPassed: 0,
      testsFailed: 0,
      problem: "no parseable Vitest JSON report found in reporter output"
    };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { failures: [], testsPassed: 0, testsFailed: 0, problem: "reporter output is not a JSON object" };
  }
  const record = parsed as Record<string, unknown>;
  const results = Array.isArray(record.testResults) ? record.testResults : null;
  if (results === null) {
    return {
      failures: [],
      testsPassed: 0,
      testsFailed: 0,
      problem: "reporter output has no testResults array (is this the Vitest JSON reporter?)"
    };
  }
  const failures: RawFailure[] = [];
  let testsPassed = 0;
  let testsFailed = 0;
  for (const file of results) {
    if (typeof file !== "object" || file === null) {
      continue;
    }
    const fileRecord = file as Record<string, unknown>;
    const assertions = Array.isArray(fileRecord.assertionResults) ? fileRecord.assertionResults : [];
    for (const assertion of assertions as readonly VitestAssertion[]) {
      if (typeof assertion !== "object" || assertion === null) {
        continue;
      }
      if (assertion.status === "passed") {
        testsPassed += 1;
        continue;
      }
      if (assertion.status !== "failed") {
        continue;
      }
      testsFailed += 1;
      const messages = Array.isArray(assertion.failureMessages) ? assertion.failureMessages : [];
      const message = messages.map((entry) => String(entry)).join("\n").trim();
      const errorType = /^([A-Za-z]*Error)\b/.exec(message)?.[1] ?? null;
      failures.push({
        testId: typeof assertion.fullName === "string" && assertion.fullName !== "" ? assertion.fullName : String(fileRecord.name ?? "unknown test"),
        errorType,
        message: message === "" ? "test failed without a failure message" : message
      });
    }
  }
  return { failures, testsPassed, testsFailed, problem: null };
}
