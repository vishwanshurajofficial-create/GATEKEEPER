import { describe, expect, it } from "vitest";
import { OmegaRuntime } from "@future-agi/omega-core";

import { checkWiring, unregisteredTools } from "../scripts/omega-wiring-check.js";
import { buildQuickstartRuntime } from "../quickstart.js";
import { toolNames } from "../tools.js";

/**
 * The generated app is only correct if the spec, the tool registry and the runtime agree. These
 * assertions are made without any model call: building the runtime constructs the real registries
 * and proves the agent spec is accepted.
 */

describe("wiring check", () => {
  it("reports no declared-but-unregistered tool", () => {
    const { missing, declared, registered } = checkWiring();
    expect(missing).toEqual([]);
    expect(registered.length).toBe(declared.length);
    expect(declared.length).toBeGreaterThan(0);
  });

  it("constructs a real OmegaRuntime", () => {
    expect(checkWiring().runtime).toBeInstanceOf(OmegaRuntime);
  });

  it("registers exactly the tools this module exports", () => {
    expect([...checkWiring().registered]).toEqual([...toolNames]);
  });

  it("detects a spec that names a tool nobody registered", () => {
    expect(unregisteredTools(["list_capsules", "launch_missiles"], ["list_capsules"])).toEqual(["launch_missiles"]);
    expect(unregisteredTools([], ["list_capsules"])).toEqual([]);
  });
});

describe("quickstart runtime", () => {
  it("builds a runtime without contacting a provider", () => {
    // Constructing the runtime must not open a socket or read a credential; only `run` would.
    expect(buildQuickstartRuntime()).toBeInstanceOf(OmegaRuntime);
  });
});
