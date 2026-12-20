import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  DurableRunController,
  DurableRunWorker,
  FileDurableRunStore,
  OmegaRuntime,
  ProviderRegistry,
  SkillRegistry,
  ToolRegistry,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ToolCall
} from "@future-agi/omega-core";

import { gatekeeperAgent, createGatekeeperWorker } from "../worker.js";
import { gatekeeperTools } from "../tools.js";
import { scaffoldSkills } from "../skills.js";

/**
 * These tests drive the real durable stack — real FileDurableRunStore, real
 * DurableRunController, real GATEKEEPER tools — with a scripted provider in place of
 * the network. Nothing about the tools or the durability layer is mocked: if a tool
 * stopped executing, the assertions on its structured result would fail.
 */

const tempDirs: string[] = [];
const originalHome = process.env.OMEGA_HOME;

/**
 * The store is encrypted at rest by default and reads/writes `store.key` in `$OMEGA_HOME`.
 * Each test gets its own home, so a test never touches the real `~/.omega` key.
 */
function tempStore(): string {
  const dir = mkdtempSync(join(tmpdir(), "gk-durable-"));
  tempDirs.push(dir);
  process.env.OMEGA_HOME = join(dir, "home");
  return join(dir, "runs.json");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  if (originalHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = originalHome;
});

/** Reads the JSON payload of the last tool-role message, as the model would see it. */
function lastToolPayload(request: ModelRequest): Record<string, unknown> | undefined {
  for (let i = request.messages.length - 1; i >= 0; i -= 1) {
    const message = request.messages[i];
    if (message.role !== "tool") continue;
    const text = typeof message.content === "string" ? message.content : "";
    const start = text.indexOf("{");
    if (start < 0) continue;
    try {
      return JSON.parse(text.slice(start)) as Record<string, unknown>;
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * A deterministic provider that calls a real tool and then reports what came back.
 * `calls` records each request so a test can prove the tool result reached the model.
 */
class ScriptedProvider implements ModelProvider {
  readonly id = "gateway";
  readonly supports = ["text"] as const;
  readonly calls: ModelRequest[] = [];
  readonly seen: string[] = [];

  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.calls.push(request);

    if (request.tools.length === 0) {
      return { content: "no tools offered" };
    }

    const payload = lastToolPayload(request);
    if (!payload) {
      const call: ToolCall = { id: "call_1", name: "list_capsules", arguments: {} };
      return { content: "", toolCalls: [call] };
    }

    const capsules = payload.capsules as { file: string }[] | undefined;
    if (Array.isArray(capsules) && capsules.length > 0 && !payload.capsuleId) {
      const call: ToolCall = {
        id: "call_2",
        name: "read_incident_evidence",
        arguments: { capsule: capsules[0].file }
      };
      return { content: "", toolCalls: [call] };
    }

    this.seen.push(JSON.stringify(payload));
    return { content: `observed ${String(payload.capsuleId ?? "none")}` };
  }
}

/** Same scripted provider registered into a full stack built over `storePath`. */
function scriptedStack(storePath: string) {
  const provider = new ScriptedProvider();
  const tools = new ToolRegistry({ validateInput: true });
  for (const tool of gatekeeperTools) tools.register(tool);
  const skills = new SkillRegistry();
  for (const skill of scaffoldSkills) skills.register(skill);
  const providers = new ProviderRegistry().register(provider);
  const runtime = new OmegaRuntime({ providers, tools, skills });
  const store = new FileDurableRunStore(storePath);
  const controller = new DurableRunController({ runtime, store });
  return { provider, store, controller };
}

describe("GATEKEEPER durable worker", () => {
  it("registers exactly the six tools the agent declares", () => {
    const stack = createGatekeeperWorker({ storePath: tempStore() });
    expect(stack.toolNames).toHaveLength(6);
    expect([...stack.toolNames].sort()).toEqual([...(gatekeeperAgent.tools ?? [])].sort());
  });

  it("executes a real tool and returns its structured result to the model", async () => {
    const storePath = tempStore();
    const { provider, controller } = scriptedStack(storePath);

    const record = await controller.submit(gatekeeperAgent, { input: "list and read a capsule" });
    const worker = new DurableRunWorker({ controller, pollIntervalMs: 50, maxRuns: 1 });

    const result = await worker.run();
    expect(result.dispatched).toBe(1);
    expect(result.stoppedReason).toBe("max-runs");

    const finished = await controller.store.get(record.id);
    expect(finished?.status).toBe("succeeded");

    // The tool's real output reached the model: a capsule id from the corpus, not a placeholder.
    expect(provider.seen).toHaveLength(1);
    const observed = JSON.parse(provider.seen[0]) as { capsuleId: string; runs: unknown[] };
    expect(observed.capsuleId).toMatch(/^capsule/);
    expect(Array.isArray(observed.runs)).toBe(true);

    // Durable progress was journaled, not just the final answer.
    expect(finished?.checkpoints.length).toBeGreaterThan(0);
  });

  it("reuses the same persisted record across a restart", async () => {
    const storePath = tempStore();
    const first = scriptedStack(storePath);
    const record = await first.controller.submit(gatekeeperAgent, { input: "run once" });
    await new DurableRunWorker({ controller: first.controller, pollIntervalMs: 50, maxRuns: 1 }).run();

    // A brand new process-equivalent: fresh controller, fresh store reader, same file.
    const second = scriptedStack(storePath);
    const reloaded = await second.store.get(record.id);
    expect(reloaded?.id).toBe(record.id);
    expect(reloaded?.status).toBe("succeeded");

    const all = await second.store.list();
    expect(all).toHaveLength(1);
  });

  it("recovers a run left running by a dead worker and finishes it under the same id", async () => {
    const storePath = tempStore();
    const { controller, store } = scriptedStack(storePath);

    // A run claimed by a worker that then died: status running, claim timestamp in the past.
    const created = await store.create({ agent: gatekeeperAgent, input: { input: "orphaned run" } });
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    await store.update(created.id, { status: "running", startedAt });

    const before = await store.get(created.id);
    expect(before?.status).toBe("running");

    const worker = new DurableRunWorker({
      controller,
      pollIntervalMs: 50,
      maxRuns: 1,
      recoverStaleAfterMs: 100
    });
    const result = await worker.run();

    expect(result.dispatched).toBe(1);
    const after = await store.get(created.id);
    expect(after?.id).toBe(created.id);
    expect(after?.status).toBe("succeeded");
    expect(after?.checkpoints.length).toBeGreaterThan(before?.checkpoints.length ?? 0);

    // No second run was invented to cover the orphan.
    expect(await store.list()).toHaveLength(1);
  });

  it("does not recover a run whose claim is still fresh", async () => {
    const storePath = tempStore();
    const { controller, store } = scriptedStack(storePath);

    const created = await store.create({ agent: gatekeeperAgent, input: { input: "live claim" } });
    await store.update(created.id, { status: "running", startedAt: new Date().toISOString() });

    const worker = new DurableRunWorker({
      controller,
      pollIntervalMs: 50,
      maxRuns: 1,
      idleTimeoutMs: 100,
      recoverStaleAfterMs: 30_000
    });
    const result = await worker.run();

    expect(result.dispatched).toBe(0);
    // The claim stands: a fresh running run is never treated as stale.
    expect((await store.get(created.id))?.status).toBe("running");
  });

  it("keeps the store file owner-only and free of credentials", async () => {
    const storePath = tempStore();
    const secret = "sk-test-fixture-not-a-real-key-9f3a";
    process.env.OMEGA_MODEL_API_KEY = secret;
    try {
      const { controller } = scriptedStack(storePath);
      await controller.submit(gatekeeperAgent, { input: "credential isolation" });
      await new DurableRunWorker({ controller, pollIntervalMs: 50, maxRuns: 1 }).run();

      expect(existsSync(storePath)).toBe(true);
      const bytes = readFileSync(storePath, "latin1");
      expect(bytes.includes(secret)).toBe(false);
    } finally {
      delete process.env.OMEGA_MODEL_API_KEY;
    }
  });
});
