// Credential access. The token is read at call time and never logged, persisted or passed to a subprocess.

export interface CredentialProvider {
  /** Returns a token, or null when the caller is anonymous (read-only public access). */
  read(): Promise<string | null>;
}

export const GITHUB_TOKEN_ENV_VARS = ["GATEKEEPER_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

/**
 * Reads a token from a named environment variable. GATEKEEPER's own variable wins over the
 * generic ones so a shell-wide `GH_TOKEN` cannot silently widen this connector's authority.
 */
export function envCredentialProvider(
  env: Readonly<Record<string, string | undefined>> = process.env
): CredentialProvider {
  return {
    async read() {
      for (const name of GITHUB_TOKEN_ENV_VARS) {
        const value = env[name];
        if (typeof value === "string" && value.trim() !== "") {
          return value.trim();
        }
      }
      return null;
    }
  };
}

export function staticCredentialProvider(token: string | null): CredentialProvider {
  return { async read() { return token; } };
}

/**
 * Removes anything token-shaped from text that is about to be shown or stored.
 * Defense in depth: this connector never builds a message from a token, but error text
 * sometimes echoes a request URL or a server body.
 */
export function scrubCredential(text: string, token: string | null): string {
  if (token === null || token.length === 0) {
    return text;
  }
  return text.split(token).join("[REDACTED:github-token]");
}
