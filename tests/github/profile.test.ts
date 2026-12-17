import { describe, expect, it, vi } from "vitest";
import { InfrastructureFailure } from "../../src/execution/docker/args.js";
import { resolveImageDigest } from "../../src/execution/docker/cli.js";
import type { ProcessOutcome } from "../../src/execution/docker/process.js";
import { DEFAULT_RUNNER_IMAGE, resolveGitHubProfile } from "../../src/github/profile.js";
import { assessIncident, toInvestigationRequest } from "../../src/github/incident.js";
import { buildDockerRunArgs } from "../../src/execution/docker/args.js";
import { collectIncident } from "../../src/github/source.js";
import { createGitHubActionsSource } from "../../src/github/source.js";
import { GitHubTransport } from "../../src/github/transport.js";
import { staticCredentialProvider } from "../../src/github/auth.js";
import { happyRoutes, scriptedFetcher } from "./fixtures.js";

const DIGEST = `sha256:${"c7972cb1d5e7bd438e9d1cd15b7c780681724290190914e5a3f78c08f2d3d15c"}`;

function outcome(stdout: string, exitCode = 0): ProcessOutcome {
  return {
    exitCode,
    timedOut: false,
    stdout,
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    signal: null,
    durationMs: 1
  };
}

describe("immutable runner image identity", () => {
  it("resolves the tag to an immutable digest and returns the profile that carries it", async () => {
    const resolved = await resolveGitHubProfile(DEFAULT_RUNNER_IMAGE, async () => DIGEST);

    expect(resolved.digest).toBe(DIGEST);
    expect(resolved.profile.container).toEqual({ reference: DEFAULT_RUNNER_IMAGE, digest: DIGEST });
    expect(resolved.profile.profileId).toBe("github-actions/vitest-node22");
  });

  it("classifies the resolved digest as passed, never skipped", async () => {
    const { source } = (() => {
      const { fetcher } = scriptedFetcher(happyRoutes());
      return {
        source: createGitHubActionsSource({
          transport: new GitHubTransport({
            baseUrl: "https://api.github.com",
            credentials: staticCredentialProvider(null),
            fetcher,
            sleep: async () => undefined
          }),
          source: "live",
          apiBase: "https://api.github.com"
        })
      };
    })();
    const incident = await collectIncident({
      source,
      repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
      runId: 9001,
      retrievedAt: "2026-03-01T11:00:00.000Z"
    });

    const resolved = (await resolveGitHubProfile(DEFAULT_RUNNER_IMAGE, async () => DIGEST)).profile;
    const verdict = assessIncident(incident, { expectedImageDigest: resolved.container?.digest ?? null, profile: resolved });

    expect(verdict.checks.find((entry) => entry.check === "image_digest")).toMatchObject({ verdict: "passed" });
    expect(verdict.eligible).toBe(true);
  });

  it("puts the resolved digest on the InvestigationRequest the engine consumes", async () => {
    const resolved = (await resolveGitHubProfile(DEFAULT_RUNNER_IMAGE, async () => DIGEST)).profile;
    const { fetcher } = scriptedFetcher(happyRoutes());
    const incident = await collectIncident({
      source: createGitHubActionsSource({
        transport: new GitHubTransport({
          baseUrl: "https://api.github.com",
          credentials: staticCredentialProvider(null),
          fetcher,
          sleep: async () => undefined
        }),
        source: "live",
        apiBase: "https://api.github.com"
      }),
      repository: { owner: "acme", name: "shop", id: "github.com/acme/shop" },
      runId: 9001,
      retrievedAt: "2026-03-01T11:00:00.000Z"
    });

    const request = toInvestigationRequest(incident, { expectedImageDigest: DIGEST, profile: resolved });
    expect(request.profile.container?.digest).toBe(DIGEST);

    // The same digest is what the hardened docker invocation would be built from.
    const runArgs = buildDockerRunArgs({
      imageDigest: request.profile.container?.digest ?? "",
      snapshotDir: "/tmp/snapshot",
      containerName: "gatekeeper-base-r1-abc",
      argv: request.profile.argv,
      limits: { memoryMb: 2048, cpus: 2, pidsLimit: 256, timeoutSeconds: 120, tmpfsSizeMb: 256 }
    });
    expect(runArgs).toContain(DIGEST);
    expect(runArgs).not.toContain(DEFAULT_RUNNER_IMAGE);
  });

  it("refuses a resolver that returns a mutable tag", async () => {
    await expect(resolveGitHubProfile(DEFAULT_RUNNER_IMAGE, async () => "2.0.0")).rejects.toThrow(
      InfrastructureFailure
    );
    await expect(resolveGitHubProfile(DEFAULT_RUNNER_IMAGE, async () => "sha256:short")).rejects.toThrow(
      /not an immutable sha256 digest/
    );
  });

  it("fails loudly instead of returning a profile without a digest", async () => {
    const resolver = vi.fn(async () => {
      throw new Error("No such image: gatekeeper-vitest-runner:2.0.0");
    });
    await expect(resolveGitHubProfile(DEFAULT_RUNNER_IMAGE, resolver)).rejects.toThrow(
      /refusing to plan an investigation without one/
    );
    await expect(resolveGitHubProfile(DEFAULT_RUNNER_IMAGE, resolver)).rejects.toMatchObject({
      detail: expect.stringContaining("No such image")
    });
    expect(resolver).toHaveBeenCalledWith(DEFAULT_RUNNER_IMAGE);
  });

  it("accepts an image id when the image has no repository digest", async () => {
    const runner = vi.fn(async () => outcome(`none|${DIGEST}|linux/arm64`));
    await expect(resolveImageDigest(runner, DEFAULT_RUNNER_IMAGE)).resolves.toEqual({
      digest: DIGEST,
      imageId: DIGEST,
      provenance: "local-image-id"
    });
  });

  it("rejects an image id that is a bare prefix rather than a full digest", async () => {
    const runner = vi.fn(async () => outcome("none|sha256:18b8cd8e0cbc|linux/arm64"));
    await expect(resolveImageDigest(runner, DEFAULT_RUNNER_IMAGE)).rejects.toThrow(
      /could not resolve an immutable id/
    );
  });

  it("rejects a non-linux image even when the id is immutable", async () => {
    const runner = vi.fn(async () => outcome(`none|${DIGEST}|windows/amd64`));
    await expect(resolveImageDigest(runner, DEFAULT_RUNNER_IMAGE)).rejects.toThrow(/not a linux image/);
  });
});
