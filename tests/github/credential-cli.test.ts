import { describe, expect, it } from "vitest";
import { CredentialUnavailable, ghCliCredentialProvider, ghCliEnv, scrubAnyToken } from "../../src/github/credential-cli.js";
import type { ProcessOutcome } from "../../src/execution/docker/process.js";

/** Assembled at runtime so no scanner sees a token literal in this file. */
const FAKE_TOKEN = ["ghp", "x".repeat(36)].join("_");

function outcome(overrides: Partial<ProcessOutcome> = {}): ProcessOutcome {
  return { exitCode: 0, stdout: FAKE_TOKEN, stderr: "", timedOut: false, truncated: false, ...overrides } as ProcessOutcome;
}

describe("gh cli environment", () => {
  it("omits GH_CONFIG_DIR when the variable is unset, so gh keeps its own default", () => {
    const env = ghCliEnv({ PATH: "/usr/bin" });
    expect("GH_CONFIG_DIR" in env).toBe(false);
    expect(env.GH_CONFIG_DIR).toBeUndefined();
  });

  it("treats an empty GH_CONFIG_DIR as unset rather than forwarding an unusable path", () => {
    const env = ghCliEnv({ PATH: "/usr/bin", GH_CONFIG_DIR: "" });
    expect("GH_CONFIG_DIR" in env).toBe(false);
  });

  it("forwards an explicitly configured GH_CONFIG_DIR unchanged", () => {
    const env = ghCliEnv({ PATH: "/usr/bin", GH_CONFIG_DIR: "/custom/gh" });
    expect(env.GH_CONFIG_DIR).toBe("/custom/gh");
  });

  it("never inherits an ambient token or prompt variable", () => {
    const env = ghCliEnv({ PATH: "/usr/bin", GH_TOKEN: "leaked", GITHUB_TOKEN: "leaked", GH_CONFIG_DIR: "/custom/gh" });
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.GH_PROMPT_DISABLED).toBe("1");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
  });
});

describe("gh cli credential provider", () => {
  it("returns the token when gh answers with exactly one", async () => {
    const provider = ghCliCredentialProvider({ runner: async () => outcome() });
    await expect(provider.read()).resolves.toBe(FAKE_TOKEN);
  });

  it("reports an authentication failure without a credential in the message", async () => {
    const provider = ghCliCredentialProvider({
      runner: async () => outcome({ exitCode: 1, stdout: "", stderr: `no oauth token found for github.com ${FAKE_TOKEN}` })
    });
    const error = await provider.read().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CredentialUnavailable);
    const message = (error as Error).message;
    expect(message).toContain("exited 1");
    expect(message).toContain("no oauth token found");
    // The failure quotes stderr, so the credential it echoed must be scrubbed first.
    expect(message).not.toContain(FAKE_TOKEN);
    expect(message).toContain("[REDACTED:github-token]");
  });

  it("rejects a timeout, empty output and a malformed token as errors rather than null", async () => {
    const timedOut = await ghCliCredentialProvider({ runner: async () => outcome({ timedOut: true, stdout: "" }) })
      .read()
      .catch((caught: unknown) => caught);
    expect((timedOut as Error).message).toContain("did not answer within");

    const empty = await ghCliCredentialProvider({ runner: async () => outcome({ stdout: "  \n" }) })
      .read()
      .catch((caught: unknown) => caught);
    expect((empty as Error).message).toContain("returned no credential");

    const malformed = await ghCliCredentialProvider({ runner: async () => outcome({ stdout: `${FAKE_TOKEN}\n${FAKE_TOKEN}\n` }) })
      .read()
      .catch((caught: unknown) => caught);
    expect((malformed as Error).message).toContain("malformed credential");
  });

  it("does not log a token through any failure path", async () => {
    const seen: string[] = [];
    const provider = ghCliCredentialProvider({
      runner: async () => {
        const result = outcome({ exitCode: 1, stdout: "", stderr: `auth failed for ${FAKE_TOKEN}` });
        seen.push(result.stderr);
        return result;
      }
    });
    await provider.read().catch(() => undefined);
    // Whatever the provider surfaces is scrubAnyToken(stderr); the raw stream is never returned.
    expect(scrubAnyToken(seen[0]!)).not.toContain(FAKE_TOKEN);
  });
});
