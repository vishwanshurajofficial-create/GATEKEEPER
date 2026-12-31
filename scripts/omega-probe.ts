import { gatewayModel, runModelProviderSmokeProof } from "@future-agi/omega-core";

import { isDirectExecution } from "../src/cli-support.js";

// One harmless inference probe: no tools, no project source, no filesystem access.
// Reads credentials only from OMEGA_MODEL_BASE_URL / OMEGA_MODEL / OMEGA_MODEL_API_KEY,
// inherited from a parent that prompted for them. Never prints the key.

const REQUIRED = ["OMEGA_MODEL_BASE_URL", "OMEGA_MODEL", "OMEGA_MODEL_API_KEY"] as const;

/** Names of the settings this probe cannot run without. */
export function missingProbeConfig(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  return REQUIRED.filter((name) => (env[name] ?? "").length === 0);
}

/** What may be printed about the configuration: the key appears only as a length. */
export function probeBanner(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  return [
    `probe: base_url=${sanitizeBaseUrl(env.OMEGA_MODEL_BASE_URL)}`,
    `probe: model=${env.OMEGA_MODEL}`,
    `probe: key=<set, ${(env.OMEGA_MODEL_API_KEY ?? "").length} chars, not shown>`
  ];
}

/** Removes every occurrence of the secret from text that is about to be printed. */
export function scrubSecret(value: unknown, secret: string): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return secret.length === 0 ? text : text.split(secret).join("<redacted>");
}

/** Logs only the URL origin (scheme + host + port): never username, password, path, query or fragment. */
export function sanitizeBaseUrl(value: string | undefined): string {
  if (value === undefined || value.length === 0) {
    return "<unset>";
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "<invalid-url>";
  }
  return `${parsed.protocol}//${parsed.host}`;
}

/** Only a `passed` receipt is exit 0; every other status is a failure. */
export function probeExitCode(status: string): 0 | 1 {
  return status === "passed" ? 0 : 1;
}

type Provider = ReturnType<typeof gatewayModel>;

export interface ProbeDeps {
  readonly env?: NodeJS.ProcessEnv;
  /** Injected in tests so no request leaves the process. */
  readonly provider?: Provider;
  readonly smokeProof?: typeof runModelProviderSmokeProof;
  readonly log?: (line: string) => void;
  readonly logError?: (line: string) => void;
}

/**
 * Runs the probe and returns its exit code instead of calling `process.exit`, so the whole path is
 * reachable from a test.
 */
export async function runProbe(deps: ProbeDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((line: string) => console.log(line));
  const logError = deps.logError ?? ((line: string) => console.error(line));
  const missing = missingProbeConfig(env);
  if (missing.length > 0) {
    logError(`probe: ${missing.join(", ")} unset — refusing to run against a fallback`);
    return 2;
  }

  // apiMode "chat" because FreePi is OpenAI Chat-Completions compatible; the model name is not
  // in the Responses-preferred list, but pinning it removes the guess.
  const provider = deps.provider ?? gatewayModel({ apiMode: "chat" });
  for (const line of probeBanner(env)) log(line);

  const receipt = await (deps.smokeProof ?? runModelProviderSmokeProof)({
    provider,
    providerKind: "gateway",
    providerModel: env.OMEGA_MODEL,
    prompt: "Reply with exactly: PROBE_OK",
    expectedText: "PROBE_OK",
    timeoutMs: 90_000,
    live: true
  });

  const key = env.OMEGA_MODEL_API_KEY ?? "";
  log(`probe: providerId=${receipt.providerId}`);
  log(`probe: status=${receipt.status}`);
  log(`probe: model=${env.OMEGA_MODEL}`);
  log(`probe: base_url=${sanitizeBaseUrl(env.OMEGA_MODEL_BASE_URL)}`);
  log(`probe: challengePassed=${receipt.challengePassed}`);
  log(`probe: responseLength=${receipt.responseContentLength}`);
  log(`probe: preview=${scrubSecret(receipt.responsePreview, key)}`);

  const code = probeExitCode(receipt.status);
  log(`probe: exit=${code}`);
  return code;
}

if (isDirectExecution(import.meta.url)) {
  process.exitCode = await runProbe();
}
