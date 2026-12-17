// Structured process spawning: argument arrays, no shell, bounded output, enforced timeout.
import { spawn } from "node:child_process";

export interface ProcessOutcome {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export interface ProcessOptions {
  readonly timeoutMs: number;
  readonly maxOutputBytes?: number;
  readonly env?: NodeJS.ProcessEnv;
}

/** 1 MiB per stream: enough for a real log, small enough that a runaway suite cannot exhaust memory. */
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

export function runProcess(argv: readonly string[], options: ProcessOptions): Promise<ProcessOutcome> {
  if (argv.length === 0) {
    return Promise.reject(new Error("runProcess requires a non-empty argv"));
  }
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      // No shell: arguments are passed through verbatim.
      shell: false,
      // An explicitly minimal environment; nothing from the host is forwarded unless named here.
      env: options.env ?? { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);

    const collect = (chunk: Buffer, sink: "out" | "err"): void => {
      const current = sink === "out" ? stdout : stderr;
      const truncated = sink === "out" ? stdoutTruncated : stderrTruncated;
      if (truncated) {
        return;
      }
      const next = current + chunk.toString("utf8");
      if (Buffer.byteLength(next, "utf8") > maxOutputBytes) {
        const clipped = next.slice(0, maxOutputBytes);
        if (sink === "out") {
          stdout = clipped;
          stdoutTruncated = true;
        } else {
          stderr = clipped;
          stderrTruncated = true;
        }
        return;
      }
      if (sink === "out") {
        stdout = next;
      } else {
        stderr = next;
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => collect(chunk, "out"));
    child.stderr?.on("data", (chunk: Buffer) => collect(chunk, "err"));

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code,
        signal,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
        stdoutTruncated,
        stderrTruncated
      });
    });
  });
}
