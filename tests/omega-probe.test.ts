import { describe, expect, it, vi } from "vitest";

import {
  missingProbeConfig,
  probeBanner,
  probeExitCode,
  runProbe,
  scrubSecret
} from "../scripts/omega-probe.js";

/**
 * The smoke-proof function is injected everywhere here, so no test reaches FreePi and none needs a
 * key. What is proven is the validation, exit-code and redaction logic — not that the provider
 * accepts a request.
 */

const KEY = "sk-test-not-a-real-key";

function configured(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    OMEGA_MODEL_BASE_URL: "https://inference.freepi.ai/v1",
    OMEGA_MODEL: "deepseek-v4.1-flash",
    OMEGA_MODEL_API_KEY: KEY,
    ...overrides
  };
}

function receipt(status: string, overrides: Record<string, unknown> = {}) {
  return {
    providerId: "gateway",
    status,
    challengePassed: status === "passed",
    responseContentLength: 8,
    responsePreview: "PROBE_OK",
    ...overrides
  } as never;
}

function recorder() {
  const lines: string[] = [];
  const errors: string[] = [];
  return { lines, errors, log: (l: string) => lines.push(l), logError: (l: string) => errors.push(l) };
}

describe("configuration validation", () => {
  it("names every unset setting", () => {
    expect(missingProbeConfig({})).toEqual(["OMEGA_MODEL_BASE_URL", "OMEGA_MODEL", "OMEGA_MODEL_API_KEY"]);
    expect(missingProbeConfig({ OMEGA_MODEL: "m" })).toEqual(["OMEGA_MODEL_BASE_URL", "OMEGA_MODEL_API_KEY"]);
    expect(missingProbeConfig({ OMEGA_MODEL_API_KEY: "" })).toContain("OMEGA_MODEL_API_KEY");
    expect(missingProbeConfig(configured())).toEqual([]);
  });
});

describe("credential-safe logging", () => {
  it("describes the key only by length", () => {
    const banner = probeBanner(configured()).join("\n");
    expect(banner).toContain(`key=<set, ${KEY.length} chars, not shown>`);
    expect(banner).not.toContain(KEY);
  });

  it("never prints an unset key length as a value", () => {
    expect(probeBanner({}).join("\n")).toContain("key=<set, 0 chars, not shown>");
  });

  it("replaces every occurrence of the secret, and leaves text alone when there is none", () => {
    expect(scrubSecret(`${KEY} and ${KEY}`, KEY)).toBe("<redacted> and <redacted>");
    expect(scrubSecret("clean", KEY)).toBe("clean");
    expect(scrubSecret({ echoed: KEY }, KEY)).toContain("<redacted>");
    expect(scrubSecret("unchanged", "")).toBe("unchanged");
    expect(scrubSecret(42, KEY)).toBe("42");
  });
});

describe("exit codes", () => {
  it("only a passed receipt is success", () => {
    expect(probeExitCode("passed")).toBe(0);
    for (const status of ["failed", "error", "timeout", "challenge-failed", ""]) {
      expect(probeExitCode(status)).toBe(1);
    }
  });
});

describe("probe execution", () => {
  it("returns 2 and prints nothing else when configuration is missing", async () => {
    const smokeProof = vi.fn();
    const r = recorder();
    const code = await runProbe({ env: {}, smokeProof, log: r.log, logError: r.logError });
    expect(code).toBe(2);
    expect(smokeProof).not.toHaveBeenCalled();
    expect(r.lines).toEqual([]);
    expect(r.errors.join("\n")).toContain("refusing to run against a fallback");
  });

  it("runs the smoke proof and returns 0 on a passed receipt", async () => {
    const smokeProof = vi.fn(async () => receipt("passed"));
    const r = recorder();
    const code = await runProbe({ env: configured(), smokeProof, log: r.log, logError: r.logError });
    expect(code).toBe(0);
    expect(smokeProof).toHaveBeenCalledOnce();
    expect(r.lines.join("\n")).toContain("status=passed");
    expect(r.lines.join("\n")).toContain("exit=0");
  });

  it("pins chat mode and the exact challenge the probe asserts", async () => {
    const seen: Record<string, unknown>[] = [];
    await runProbe({
      env: configured(),
      provider: { marker: "injected" } as never,
      smokeProof: (async (options: Record<string, unknown>) => (seen.push(options), receipt("passed"))) as never,
      log: () => {},
      logError: () => {}
    });
    expect(seen[0]).toMatchObject({
      providerKind: "gateway",
      providerModel: "deepseek-v4.1-flash",
      expectedText: "PROBE_OK",
      live: true
    });
    expect(seen[0]!.provider).toEqual({ marker: "injected" });
  });

  it("returns 1 on a failed receipt and still prints the diagnostics", async () => {
    const smokeProof = vi.fn(async () => receipt("failed", { challengePassed: false }));
    const r = recorder();
    const code = await runProbe({ env: configured(), smokeProof, log: r.log, logError: r.logError });
    expect(code).toBe(1);
    expect(r.lines.join("\n")).toContain("challengePassed=false");
    expect(r.lines.join("\n")).toContain("exit=1");
  });

  it("returns 1 for an unexpected status rather than assuming success", async () => {
    const code = await runProbe({
      env: configured(),
      smokeProof: (async () => receipt("unexpected")) as never,
      log: () => {},
      logError: () => {}
    });
    expect(code).toBe(1);
  });

  it("redacts a key echoed back inside the response preview", async () => {
    const smokeProof = vi.fn(async () => receipt("passed", { responsePreview: `echoed ${KEY}` }));
    const r = recorder();
    await runProbe({ env: configured(), smokeProof, log: r.log, logError: r.logError });
    const printed = r.lines.join("\n");
    expect(printed).not.toContain(KEY);
    // The surrounding text survives; only the secret is replaced.
    expect(printed).toContain("preview=echoed <redacted>");
  });

  it("propagates a thrown provider error instead of reporting a pass", async () => {
    await expect(
      runProbe({
        env: configured(),
        smokeProof: (async () => {
          throw new Error("network down");
        }) as never,
        log: () => {},
        logError: () => {}
      })
    ).rejects.toThrow("network down");
  });
});
