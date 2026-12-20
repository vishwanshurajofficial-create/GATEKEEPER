import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  applyProviderDefaults,
  defaultRuntime,
  missingProviderSettings,
  readHiddenKey,
  registerGatekeeperTools,
  registerScaffoldSkills,
  resolveApiKey,
  runToolsLiveProbe
} from "../scripts/omega-tools-live.js";

/**
 * Every test here supplies its own runtime double, so no request ever leaves the process and no key
 * is required. The default runtime — the one that really calls a model — is exercised only by a
 * human running the script directly.
 */

const KEY = "sk-test-not-a-real-key";

function recorder() {
  const lines: string[] = [];
  const errors: string[] = [];
  const calls: unknown[] = [];
  const runtime = {
    run: vi.fn(async (agent: unknown, options: unknown) => {
      calls.push({ agent, options });
      return { content: "capsule-1 classified as regressed" };
    })
  };
  return { lines, errors, calls, runtime };
}

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { OMEGA_MODEL_API_KEY: KEY, ...overrides };
}

describe("provider configuration", () => {
  it("applies the documented defaults without overwriting what is set", () => {
    const blank: NodeJS.ProcessEnv = {};
    applyProviderDefaults(blank);
    expect(blank.OMEGA_MODEL_BASE_URL).toBe(DEFAULT_BASE_URL);
    expect(blank.OMEGA_MODEL).toBe(DEFAULT_MODEL);

    const explicit: NodeJS.ProcessEnv = { OMEGA_MODEL_BASE_URL: "http://localhost:1234", OMEGA_MODEL: "my-model" };
    applyProviderDefaults(explicit);
    expect(explicit.OMEGA_MODEL_BASE_URL).toBe("http://localhost:1234");
    expect(explicit.OMEGA_MODEL).toBe("my-model");
  });

  it("reports exactly which settings are missing, ignoring whitespace-only values", () => {
    expect(missingProviderSettings({})).toHaveLength(3);
    expect(missingProviderSettings({ OMEGA_MODEL_API_KEY: "   " })).toContain("OMEGA_MODEL_API_KEY");
    expect(
      missingProviderSettings({ OMEGA_MODEL_BASE_URL: "u", OMEGA_MODEL: "m", OMEGA_MODEL_API_KEY: "k" })
    ).toEqual([]);
  });

  it("prefers the environment key and prompts only when it is absent", async () => {
    const prompt = vi.fn(async () => "from-prompt");
    await expect(resolveApiKey({ OMEGA_MODEL_API_KEY: ` ${KEY} ` }, prompt)).resolves.toBe(KEY);
    expect(prompt).not.toHaveBeenCalled();

    const blank = vi.fn(async () => "from-prompt");
    await expect(resolveApiKey({ OMEGA_MODEL_API_KEY: "   " }, blank)).resolves.toBe("from-prompt");
    expect(blank).toHaveBeenCalledOnce();
  });
});

describe("hidden key prompt", () => {
  it("returns the typed key and swallows the echo, releasing only the newline", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const written: string[] = [];
    output.on("data", (chunk: Buffer) => written.push(chunk.toString()));

    const pending = readHiddenKey({ input, output });
    input.write(`${KEY}\n`);
    await expect(pending).resolves.toBe(KEY);

    // The prompt itself is hidden; only line breaks reach the terminal.
    const text = written.join("");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("FreePi API key");
  });

  it("resolves empty rather than hanging when the stream closes unanswered", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const pending = readHiddenKey({ input, output });
    input.end();
    await expect(pending).resolves.toBe("");
  });
});

describe("default runtime construction", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("builds the real registries and pairs them with the real agent document", async () => {
    // No request is made here: constructing the runtime is not running it.
    vi.stubEnv("OMEGA_MODEL_API_KEY", KEY);
    vi.stubEnv("OMEGA_MODEL_BASE_URL", DEFAULT_BASE_URL);
    vi.stubEnv("OMEGA_MODEL", DEFAULT_MODEL);

    const target = await defaultRuntime(env());
    expect(typeof target.runtime.run).toBe("function");
    // The agent document is the real one, not a placeholder.
    expect(target.agent).toMatchObject({ id: "gatekeeper" });
    expect(target.agent).toHaveProperty("instructions");
  });
});

describe("registry construction", () => {
  it("registers every real tool and skill, in order, exactly once", () => {
    const seen: string[] = [];
    const registry = { register: (item: { name: string }) => seen.push(item.name) };
    registerGatekeeperTools(registry, [{ name: "list_capsules" }, { name: "diagnose_evidence" }]);
    registerScaffoldSkills(registry, [{ name: "repo-inspection" }]);
    expect(seen).toEqual(["list_capsules", "diagnose_evidence", "repo-inspection"]);
  });

  it("registers into a Set-backed registry too, so the seam is registry-agnostic", () => {
    const set = new Set<string>();
    registerGatekeeperTools({ register: (item: string) => set.add(item) }, ["a", "b", "a"]);
    expect([...set]).toEqual(["a", "b"]);
  });
});

describe("probe execution", () => {
  it("runs one turn with the tool-directed input and exits 0", async () => {
    const r = recorder();
    const local = env();
    const code = await runToolsLiveProbe({
      env: local,
      buildRuntime: async () => ({ runtime: r.runtime, agent: { id: "agent" } }),
      log: (line) => r.lines.push(line),
      logError: (line) => r.errors.push(line),
      now: () => 1000
    });

    expect(code).toBe(0);
    expect(r.runtime.run).toHaveBeenCalledOnce();
    const { agent, options } = r.calls[0] as {
      agent: unknown;
      options: Record<string, unknown>;
    };
    expect(agent).toEqual({ id: "agent" });
    expect(options.input).toContain("list_capsules");
    expect(options.sessionId).toBe("probe-1000");
    expect(r.lines.join("\n")).toContain("capsule-1 classified as regressed");
  });

  it("passes the real agent document through to the runtime", async () => {
    const r = recorder();
    const received: unknown[] = [];
    await runToolsLiveProbe({
      env: env(),
      buildRuntime: async () => ({
        runtime: { run: async (agent) => (received.push(agent), { content: "ok" }) },
        agent: { marker: "the-real-agent-json" }
      }),
      log: () => {},
      logError: () => {}
    });
    expect(received).toEqual([{ marker: "the-real-agent-json" }]);
  });

  it("always unsets the key, on success and on failure", async () => {
    const ok = env();
    await runToolsLiveProbe({
      env: ok,
      buildRuntime: async () => ({ runtime: recorder().runtime, agent: {} }),
      log: () => {},
      logError: () => {}
    });
    expect(ok.OMEGA_MODEL_API_KEY).toBeUndefined();

    const bad = env();
    await runToolsLiveProbe({
      env: bad,
      buildRuntime: async () => ({
        runtime: { run: async () => { throw new Error("auth"); } },
        agent: {}
      }),
      log: () => {},
      logError: () => {}
    });
    expect(bad.OMEGA_MODEL_API_KEY).toBeUndefined();
  });

  it("returns 1 and reports when the model call fails", async () => {
    const r = recorder();
    const code = await runToolsLiveProbe({
      env: env(),
      buildRuntime: async () => ({
        runtime: { run: async () => { throw new Error("401 Unauthorized"); } },
        agent: {}
      }),
      log: (line) => r.lines.push(line),
      logError: (line) => r.errors.push(line)
    });
    expect(code).toBe(1);
    expect(r.errors.join("\n")).toContain("PROBE FAILED");
    expect(r.errors.join("\n")).toContain("401 Unauthorized");
    expect(r.lines.join("\n")).toContain("key unset");
  });

  it("reports a non-Error rejection without throwing", async () => {
    const r = recorder();
    const code = await runToolsLiveProbe({
      env: env(),
      buildRuntime: async () => ({
        runtime: { run: async () => { throw "plain string"; } },
        agent: {}
      }),
      log: () => {},
      logError: (line) => r.errors.push(line)
    });
    expect(code).toBe(1);
    expect(r.errors.join("\n")).toContain("plain string");
  });

  it("fails before building a runtime when no key can be obtained", async () => {
    const buildRuntime = vi.fn(async () => ({ runtime: recorder().runtime, agent: {} }));
    const r = recorder();
    const code = await runToolsLiveProbe({
      env: {},
      promptForKey: async () => "",
      buildRuntime,
      log: () => {},
      logError: (line) => r.errors.push(line)
    });
    expect(code).toBe(1);
    expect(buildRuntime).not.toHaveBeenCalled();
    expect(r.errors.join("\n")).toContain("empty key");
  });

  it("redacts the credential from echoed content and from error text", async () => {
    const r = recorder();
    await runToolsLiveProbe({
      env: env(),
      buildRuntime: async () => ({ runtime: { run: async () => ({ content: `leaked ${KEY}` }) }, agent: {} }),
      log: (line) => r.lines.push(line),
      logError: (line) => r.errors.push(line)
    });
    const printed = [...r.lines, ...r.errors].join("\n");
    expect(printed).not.toContain(KEY);
    expect(printed).toContain("<redacted>");

    const failing = recorder();
    await runToolsLiveProbe({
      env: env(),
      buildRuntime: async () => ({
        runtime: { run: async () => { throw new Error(`bad key ${KEY}`); } },
        agent: {}
      }),
      log: (line) => failing.lines.push(line),
      logError: (line) => failing.errors.push(line)
    });
    expect([...failing.lines, ...failing.errors].join("\n")).not.toContain(KEY);
  });
});
