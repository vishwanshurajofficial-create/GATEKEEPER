import { describe, expect, it, vi } from "vitest";

import { runOfflineOrchestration } from "../scripts/omega-offline-orchestration.js";

/**
 * The orchestration proof: a deterministic offline provider asks the runtime to call real GATEKEEPER
 * tools, and the durable stack has to dispatch them and feed the real results back.
 *
 * Running it here asserts the claim the script exists to make — that tools are actually dispatched
 * and that the run reaches `succeeded` with its identity preserved — without trusting its console
 * output alone. No network call and no credential are involved.
 */
describe("offline orchestration", () => {
  it("dispatches the real tools and succeeds, returning exit code 0", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    let code: number;
    try {
      code = await runOfflineOrchestration();
    } finally {
      log.mockRestore();
    }

    expect(code).toBe(0);

    const report = JSON.parse(lines.join("\n")) as {
      networkUsed: boolean;
      credentialRead: boolean;
      runStatusSubmitted: string;
      finalStatus: string;
      identityPreserved: boolean;
      checkpoints: number;
      toolsDispatched: string[];
      listedCapsuleCount: number | null;
      provider: string;
    };

    // The report must be honest about what it did.
    expect(report.networkUsed).toBe(false);
    expect(report.credentialRead).toBe(false);
    expect(report.provider).toMatch(/deterministic offline test provider/);

    // The durable stack really ran the agent.
    expect(report.runStatusSubmitted).toBe("queued");
    expect(report.finalStatus).toBe("succeeded");
    expect(report.identityPreserved).toBe(true);
    expect(report.checkpoints).toBeGreaterThan(0);

    // Exactly the two tools the script claims, and real results behind them.
    expect(report.toolsDispatched).toEqual(["list_capsules", "read_incident_evidence"]);
    expect(report.listedCapsuleCount).toBeGreaterThan(0);
  }, 60_000);
});
