import { describe, expect, it, vi } from "vitest";

import {
  missingProbeConfig,
  probeBanner,
  probeExitCode,
  runProbe,
  sanitizeBaseUrl,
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
  it("never discloses the key or its length", () => {
    const sentinel = "sk-sentinel-not-a-real-key";
    const banner = probeBanner({ ...configured(), OMEGA_MODEL_API_KEY: sentinel }).join("\n");
    expect(banner).not.toContain(sentinel);
    expect(banner).not.toContain(String(sentinel.length));
    expect(banner).toContain("key=<omitted>");
  });

  it("uses the static marker even when the key is unset", () => {
    expect(probeBanner({}).join("\n")).toContain("key=<omitted>");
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

  it("never logs the API key or a preview containing it", async () => {
    const smokeProof = vi.fn(async () => receipt("passed", { responsePreview: `echoed ${KEY}` }));
    const r = recorder();
    await runProbe({ env: configured(), smokeProof, log: r.log, logError: r.logError });
    const printed = r.lines.join("\n");
    expect(printed).not.toContain(KEY);
    expect(printed).not.toContain("echoed");
    expect(printed).toContain("preview=<redacted>");
  });

  it("redacts a sentinel API key from captured output", async () => {
    const sentinel = "sk-live-not-a-real-sentinel-key";
    const smokeProof = vi.fn(async () => receipt("passed", { responsePreview: `echoed ${sentinel}` }));
    const r = recorder();
    await runProbe({ env: configured({ OMEGA_MODEL_API_KEY: sentinel }), smokeProof, log: r.log, logError: r.logError });
    const printed = r.lines.join("\n");
    expect(printed).not.toContain(sentinel);
    expect(printed).toContain("preview=<redacted>");
  });

  it("handles success, failure and malformed responses without logging the key", async () => {
    const KEY = "sk-test-not-a-real-key";
    for (const status of ["passed", "failed", "unexpected"]) {
      const smokeProof = vi.fn(async () => receipt(status, { responsePreview: `echoed ${KEY}` }));
      const r = recorder();
      await runProbe({ env: configured(), smokeProof, log: r.log, logError: r.logError });
      const printed = r.lines.join("\n");
      expect(printed).not.toContain(KEY);
      expect(printed).toContain("preview=<redacted>");
    }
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

describe("sanitizeBaseUrl", () => {
  it("logs only the origin for a normal URL", () => {
    expect(sanitizeBaseUrl("https://inference.freepi.ai/v1")).toBe("https://inference.freepi.ai");
  });

  it("never logs username or password", () => {
    const sanitized = sanitizeBaseUrl("https://user:secret@host.example.com/v1");
    expect(sanitized).toBe("https://host.example.com");
    expect(sanitized).not.toContain("user");
    expect(sanitized).not.toContain("secret");
  });

  it("never logs query parameters", () => {
    const sanitized = sanitizeBaseUrl("https://host.example.com/?token=SECRET&q=1");
    expect(sanitized).toBe("https://host.example.com");
    expect(sanitized).not.toContain("token");
    expect(sanitized).not.toContain("SECRET");
    expect(sanitized).not.toContain("?");
  });

  it("never logs URL fragments", () => {
    const sanitized = sanitizeBaseUrl("https://host.example.com/#token=FRAGMENT");
    expect(sanitized).toBe("https://host.example.com");
    expect(sanitized).not.toContain("FRAGMENT");
    expect(sanitized).not.toContain("#");
  });

  it("includes the port when present", () => {
    expect(sanitizeBaseUrl("https://host.example.com:8443/v1")).toBe("https://host.example.com:8443");
  });

  it("handles an unset value", () => {
    expect(sanitizeBaseUrl(undefined)).toBe("<unset>");
    expect(sanitizeBaseUrl("")).toBe("<unset>");
  });

  it("handles a malformed URL safely", () => {
    expect(sanitizeBaseUrl("://not-a-url")).toBe("<invalid-url>");
    expect(sanitizeBaseUrl("no-scheme-at-all")).toBe("<invalid-url>");
  });
});

describe("probe never leaks URL credentials into output", () => {
  it("omits credentials embedded in base_url from captured logs", async () => {
    const smokeProof = vi.fn(async () => receipt("passed"));
    const r = recorder();
    const code = await runProbe({
      env: configured({
        OMEGA_MODEL_BASE_URL: "https://leak-user:leak-pass@host.example.com/path?token=SECRET#frag"
      }),
      smokeProof,
      log: r.log,
      logError: r.logError
    });
    expect(code).toBe(0);
    const printed = r.lines.join("\n");
    expect(printed).not.toContain("leak-user");
    expect(printed).not.toContain("leak-pass");
    expect(printed).not.toContain("SECRET");
    expect(printed).not.toContain("frag");
    expect(printed).not.toContain("/path");
    expect(printed).not.toContain("?");
    expect(printed).not.toContain("#");
    expect(printed).toContain("base_url=https://host.example.com");
  });

  it("logs a safe placeholder for a malformed base_url", async () => {
    const smokeProof = vi.fn(async () => receipt("passed"));
    const r = recorder();
    await runProbe({
      env: configured({ OMEGA_MODEL_BASE_URL: "://broken" }),
      smokeProof,
      log: r.log,
      logError: r.logError
    });
    const printed = r.lines.join("\n");
    expect(printed).toContain("base_url=<invalid-url>");
  });
});
