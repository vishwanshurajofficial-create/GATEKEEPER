import { describe, expect, it } from "vitest";
import { assertExecutionProfile, assertInvestigationRequest, ValidationError } from "../src/validate.js";
import { compareEnvironments, verifyProfileEnvironment } from "../src/execution/environment.js";
import type { ExecutionEnvironment, ExecutionProfile } from "../src/domain.js";

const ENV: ExecutionEnvironment = { os: "macOS", arch: "arm64", runtime: "node 22", ciProvider: null, container: null };

const PROFILE: ExecutionProfile = {
  profileId: "vitest-node22-host",
  language: "typescript",
  testRunner: "vitest",
  argv: ["npx", "vitest", "run"],
  repetitions: 2,
  timeoutSeconds: 60,
  container: null
};

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repository: "org/repo",
    title: "investigate",
    baseCommit: { repository: "org/repo", sha: "aaaaaaa1", ref: "main" },
    prCommit: { repository: "org/repo", sha: "bbbbbbb2", ref: "pr" },
    profile: PROFILE,
    ...overrides
  };
}

describe("boundary validation", () => {
  it("accepts a well-formed request and trims its fields", () => {
    const parsed = assertInvestigationRequest(request({ title: "  investigate  " }));
    expect(parsed.title).toBe("investigate");
    expect(parsed.profile.argv).toEqual(["npx", "vitest", "run"]);
  });

  it("rejects a non-object request", () => {
    expect(() => assertInvestigationRequest("nope")).toThrow(ValidationError);
    expect(() => assertInvestigationRequest(null)).toThrow(/must be an object/);
  });

  it("rejects identical base and PR revisions", () => {
    expect(() =>
      assertInvestigationRequest(request({ prCommit: { repository: "org/repo", sha: "aaaaaaa1", ref: "pr" } }))
    ).toThrow(/must differ/);
  });

  it("rejects a SHA that is not a hex revision id", () => {
    expect(() =>
      assertInvestigationRequest(request({ baseCommit: { repository: "org/repo", sha: "not-a-sha", ref: "main" } }))
    ).toThrow(/lowercase hex/);
  });

  it("rejects commits from different repositories", () => {
    expect(() =>
      assertInvestigationRequest(request({ prCommit: { repository: "other/repo", sha: "bbbbbbb2", ref: "pr" } }))
    ).toThrow(/same repository/);
  });

  it("rejects an unsupported language or test runner", () => {
    expect(() => assertExecutionProfile({ ...PROFILE, language: "python" })).toThrow(/profile.language/);
    expect(() => assertExecutionProfile({ ...PROFILE, testRunner: "jest" })).toThrow(/profile.testRunner/);
  });

  it("rejects a command string instead of an argv array", () => {
    expect(() => assertExecutionProfile({ ...PROFILE, argv: "npx vitest run" })).toThrow(/non-empty array/);
    expect(() => assertExecutionProfile({ ...PROFILE, argv: [] })).toThrow(/non-empty array/);
  });

  it("enforces the repetition-count bounds", () => {
    expect(() => assertExecutionProfile({ ...PROFILE, repetitions: 1 })).toThrow(/between 2 and 10/);
    expect(() => assertExecutionProfile({ ...PROFILE, repetitions: 11 })).toThrow(/between 2 and 10/);
    expect(() => assertExecutionProfile({ ...PROFILE, repetitions: 2.5 })).toThrow(/between 2 and 10/);
    expect(assertExecutionProfile({ ...PROFILE, repetitions: 10 }).repetitions).toBe(10);
  });

  it("rejects a container tag without an immutable digest", () => {
    expect(() =>
      assertExecutionProfile({ ...PROFILE, container: { reference: "node:22", digest: "latest" } })
    ).toThrow(/must be an immutable sha256: digest, not a tag/);
  });

  it("accepts a container reference with a digest", () => {
    const digest = "sha256:" + "a".repeat(64);
    const parsed = assertExecutionProfile({ ...PROFILE, container: { reference: "node:22", digest } });
    expect(parsed.container?.digest).toBe(digest);
  });
});

describe("environment equivalence", () => {
  it("treats identical environments as equivalent", () => {
    expect(compareEnvironments(ENV, { ...ENV }).equivalent).toBe(true);
  });

  it("reports every material difference", () => {
    const comparison = compareEnvironments(ENV, { ...ENV, os: "Ubuntu 24.04", runtime: "node 20" });
    expect(comparison.equivalent).toBe(false);
    expect(comparison.differences).toHaveLength(2);
    expect(comparison.differences.join(" ")).toContain("os");
  });

  it("treats a differing container digest as a mismatch", () => {
    const a = { ...ENV, container: { reference: "node:22", digest: "sha256:" + "a".repeat(64) } };
    const b = { ...ENV, container: { reference: "node:22", digest: "sha256:" + "b".repeat(64) } };
    expect(compareEnvironments(a, b).equivalent).toBe(false);
  });

  it("rejects an environment that does not match the declared profile", () => {
    const containerProfile = { ...PROFILE, container: { reference: "node:22", digest: "sha256:" + "a".repeat(64) } };
    expect(verifyProfileEnvironment(containerProfile, ENV).differences).toHaveLength(1);
    expect(verifyProfileEnvironment(PROFILE, ENV).equivalent).toBe(true);
  });
});
