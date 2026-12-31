import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTAINER_LIMITS,
  InfrastructureFailure,
  assertContainerLimits,
  assertNoForbiddenFlags,
  buildDockerRunArgs
} from "../../src/execution/docker/args.js";

const DIGEST = "sha256:" + "a".repeat(64);

function args(overrides: Partial<Parameters<typeof buildDockerRunArgs>[0]> = {}): string[] {
  return buildDockerRunArgs({
    imageDigest: DIGEST,
    snapshotDir: "/var/folders/x/gatekeeper-docker-1/base-abc",
    containerName: "gatekeeper-base-r1",
    argv: ["npx", "vitest", "run", "--reporter=json"],
    limits: DEFAULT_CONTAINER_LIMITS,
    ...overrides
  });
}

describe("docker run argument construction", () => {
  it("applies every isolation flag", () => {
    const built = args();
    const has = (flag: string, value?: string): boolean => {
      const index = built.indexOf(flag);
      return value === undefined ? index !== -1 : index !== -1 && built[index + 1] === value;
    };
    expect(has("--network", "none")).toBe(true);
    expect(has("--cap-drop", "ALL")).toBe(true);
    expect(has("--security-opt", "no-new-privileges")).toBe(true);
    expect(built).toContain("--read-only");
    expect(has("--user", "1000:1000")).toBe(true);
    expect(has("--memory", "2048m")).toBe(true);
    expect(has("--memory-swap", "2048m")).toBe(true);
    expect(has("--cpus", "2")).toBe(true);
    expect(has("--pids-limit", "256")).toBe(true);
    expect(built).toContain("--rm");
  });

  it("mounts the snapshot read-only and provides only a tmpfs for writes", () => {
    const built = args();
    const mountIndex = built.indexOf("--mount");
    expect(built[mountIndex + 1]).toBe(
      "type=bind,source=/var/folders/x/gatekeeper-docker-1/base-abc,target=/work,readonly"
    );
    expect(built.some((arg) => arg.startsWith("/tmp:rw,nosuid,nodev,exec,size="))).toBe(true);
    // The tmpfs must stay exec-capable, because the harness runs the test runner from it.
    expect(built.find((arg) => arg.startsWith("/tmp:"))).toContain("exec");
  });

  it("passes the test command as separate arguments after the image digest", () => {
    const built = args({ argv: ["npx", "vitest", "run"] });
    const imageIndex = built.indexOf(DIGEST);
    expect(imageIndex).toBeGreaterThan(0);
    expect(built.slice(imageIndex + 1)).toEqual(["npx", "vitest", "run"]);
  });

  it("quotes nothing: each argv element stays exactly one argument", () => {
    const built = args({ argv: ["npx", "vitest", "run", "--testNamePattern=$(touch /tmp/pwned)"] });
    expect(built.filter((arg) => arg.includes("touch /tmp/pwned"))).toHaveLength(1);
    expect(built.some((arg) => arg === "-c" || arg === "sh" || arg === "bash")).toBe(false);
  });

  it("passes only non-credential environment variables into Docker", () => {
    const built = args();
    const envValues = built.flatMap((arg, index) => (arg === "--env" ? [built[index + 1]!] : []));
    expect(envValues).toEqual(["HOME=/tmp", "CI=true"]);
    const joined = built.join("\n");
    for (const secretName of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "GATEKEEPER_GITHUB_TOKEN",
      "AWS_ACCESS_KEY_ID",
      "SSH_AUTH_SOCK",
      "DOCKER_AUTH_CONFIG"
    ]) {
      expect(joined).not.toContain(secretName);
    }
  });

  it("refuses a mutable tag as the execution identity", () => {
    expect(() => args({ imageDigest: "node:22" })).toThrow(InfrastructureFailure);
    expect(() => args({ imageDigest: "sha256:short" })).toThrow(/immutable sha256 digest/);
  });

  it("refuses a malformed container name or relative snapshot path", () => {
    expect(() => args({ containerName: "bad name!" })).toThrow(/invalid container name/);
    expect(() => args({ snapshotDir: "relative/path" })).toThrow(/absolute path/);
    expect(() => args({ snapshotDir: "/tmp/a,b" })).toThrow(/must not contain a comma/);
  });

  it("refuses an empty test command", () => {
    expect(() => args({ argv: [] })).toThrow(/argv is empty/);
  });

  it("never emits a privileged, host-network or socket-exposing flag", () => {
    const built = args();
    expect(() => assertNoForbiddenFlags(built)).not.toThrow();
    for (const forbidden of ["--privileged", "--network=host", "--cap-add", "--volume", "-v", "--device"]) {
      expect(built).not.toContain(forbidden);
    }
    expect(built.join(" ")).not.toContain("docker.sock");
    expect(() => assertNoForbiddenFlags([...built, "--privileged"])).toThrow(/forbidden docker flag/);
    expect(() => assertNoForbiddenFlags([...built, "--mount", "type=bind,source=/var/run/docker.sock,target=/s"])).toThrow(
      /docker socket/
    );
  });
});

describe("container resource limits", () => {
  it("defaults to a conservative budget for a 16 GB host", () => {
    expect(DEFAULT_CONTAINER_LIMITS.memoryMb).toBe(2048);
    expect(DEFAULT_CONTAINER_LIMITS.cpus).toBe(2);
    expect(DEFAULT_CONTAINER_LIMITS.memoryMb).toBeLessThan(16 * 1024);
  });

  it("rejects nonsensical limits instead of passing them to docker", () => {
    expect(() => assertContainerLimits({ ...DEFAULT_CONTAINER_LIMITS, memoryMb: 0 })).toThrow(/memoryMb/);
    expect(() => assertContainerLimits({ ...DEFAULT_CONTAINER_LIMITS, cpus: 99 })).toThrow(/cpus/);
    expect(() => assertContainerLimits({ ...DEFAULT_CONTAINER_LIMITS, pidsLimit: 1.5 })).toThrow(/pidsLimit/);
    expect(() => assertContainerLimits({ ...DEFAULT_CONTAINER_LIMITS, timeoutSeconds: 0 })).toThrow(/timeoutSeconds/);
  });
});
