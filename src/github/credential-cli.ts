// GitHub CLI credential provider. The token is read into memory, validated, and never logged or stored.
import { InfrastructureFailure } from "../execution/docker/args.js";
import { runProcess, type ProcessOutcome } from "../execution/docker/process.js";
import type { CredentialProvider } from "./auth.js";

export interface GhRunner {
  (argv: readonly string[], timeoutMs: number): Promise<ProcessOutcome>;
}

/** A fixed executable and a fixed argument array. No shell, no interpolation, no user input. */
export const GH_BINARY = process.env.GATEKEEPER_GH_BIN ?? "gh";
export const GH_TOKEN_ARGV = ["auth", "token", "--hostname", "github.com"] as const;

/** Five seconds: a keyring read either answers immediately or the user gets an unambiguous error. */
export const GH_TOKEN_TIMEOUT_MS = 5_000;

/** One token-shaped line. Anything else — banners, empty output, multi-line output — is rejected. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,}$/;

/**
 * `gh` with a minimal environment: no browser, no prompts, no host token variables inherited.
 * GH_CONFIG_DIR is forwarded only when it is set, so `gh` falls back to its own default config
 * directory; an empty string is not that default, it makes `gh` fail to find its own config.
 */
export function ghCliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    PATH: env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...(env.GH_CONFIG_DIR ? { GH_CONFIG_DIR: env.GH_CONFIG_DIR } : {})
  };
}

export const defaultGhRunner: GhRunner = (argv, timeoutMs) =>
  runProcess([GH_BINARY, ...argv], {
    timeoutMs,
    maxOutputBytes: 8 * 1024,
    env: ghCliEnv()
  });

export class CredentialUnavailable extends InfrastructureFailure {
  constructor(message: string) {
    super(message);
  }
}

export interface GhCredentialOptions {
  readonly runner?: GhRunner;
  readonly timeoutMs?: number;
}

/**
 * Reads the existing `gh` keyring session. There is deliberately no fallback: if this provider is
 * chosen and returns null, the caller makes an anonymous request and says so — it never retries
 * with a different credential source, and a failure here is an error rather than a silent downgrade.
 */
export function ghCliCredentialProvider(options: GhCredentialOptions = {}): CredentialProvider {
  const runner = options.runner ?? defaultGhRunner;
  const timeoutMs = options.timeoutMs ?? GH_TOKEN_TIMEOUT_MS;
  return {
    async read(): Promise<string | null> {
      const outcome = await runner(GH_TOKEN_ARGV, timeoutMs);
      if (outcome.timedOut) {
        throw new CredentialUnavailable(`gh auth token did not answer within ${timeoutMs}ms`);
      }
      if (outcome.exitCode !== 0) {
        // stderr is scrubbed before it is quoted: a CLI failure may echo the credential it failed on.
        throw new CredentialUnavailable(
          `gh auth token exited ${outcome.exitCode}: ${scrubAnyToken(outcome.stderr).slice(0, 300) || "no detail"}`
        );
      }
      const token = outcome.stdout.trim();
      if (token === "") {
        throw new CredentialUnavailable("gh auth token returned no credential; run `gh auth login` first");
      }
      if (token.includes("\n") || !TOKEN_PATTERN.test(token)) {
        throw new CredentialUnavailable("gh auth token returned a malformed credential");
      }
      return token;
    }
  };
}

/** Removes any token-shaped run from text that is about to be shown or thrown. */
export function scrubAnyToken(text: string): string {
  return text.replace(/\b(?:gh[pousr]_)[A-Za-z0-9]{20,}\b/g, "[REDACTED:github-token]");
}
