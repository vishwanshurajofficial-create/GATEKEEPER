import { describe, expect, it } from "vitest";
import { parseVitestJson } from "../../src/execution/docker/reporter.js";

const passing = JSON.stringify({
  numTotalTests: 1,
  testResults: [{ name: "/tmp/repo/src/cart.test.ts", status: "passed", assertionResults: [{ fullName: "cart > sums", status: "passed" }] }]
});

const failing = JSON.stringify({
  testResults: [
    {
      name: "/tmp/repo/src/cart.test.ts",
      status: "failed",
      assertionResults: [
        { fullName: "cart > sums line items", status: "passed" },
        {
          fullName: "cart > applies a percentage discount",
          status: "failed",
          failureMessages: ["AssertionError: expected 4050 to be 4048\n    at /tmp/repo/src/cart.test.ts:14:31"]
        }
      ]
    }
  ]
});

describe("vitest json reporter parsing", () => {
  it("extracts a failure with its test id, error type and message", () => {
    const parsed = parseVitestJson(failing);
    expect(parsed.problem).toBeNull();
    expect(parsed.testsPassed).toBe(1);
    expect(parsed.testsFailed).toBe(1);
    expect(parsed.failures).toHaveLength(1);
    expect(parsed.failures[0]?.testId).toBe("cart > applies a percentage discount");
    expect(parsed.failures[0]?.errorType).toBe("AssertionError");
    expect(parsed.failures[0]?.message).toContain("expected 4050 to be 4048");
  });

  it("reports no failures for a passing suite", () => {
    const parsed = parseVitestJson(passing);
    expect(parsed.failures).toEqual([]);
    expect(parsed.testsPassed).toBe(1);
    expect(parsed.problem).toBeNull();
  });

  it("tolerates tooling noise before the JSON body", () => {
    const parsed = parseVitestJson(`> fixture@1.0.0 test\n> vitest run\n${failing}`);
    expect(parsed.failures).toHaveLength(1);
  });

  it("flags empty reporter output instead of inventing a verdict", () => {
    expect(parseVitestJson("").problem).toMatch(/no output/);
    expect(parseVitestJson("   \n").problem).toMatch(/no output/);
  });

  it("flags malformed json", () => {
    const parsed = parseVitestJson('{"testResults": [ }');
    expect(parsed.problem).toMatch(/no parseable Vitest JSON/);
    expect(parsed.failures).toEqual([]);
  });

  it("ignores trailer text after the JSON report", () => {
    // The default reporter prints a summary after the JSON line; that must not spoil the parse.
    const parsed = parseVitestJson(`${failing}\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed (2)\n`);
    expect(parsed.problem).toBeNull();
    expect(parsed.failures).toHaveLength(1);
  });

  it("flags json that is not a vitest report", () => {
    expect(parseVitestJson('{"ok":true}').problem).toMatch(/no testResults array/);
    expect(parseVitestJson("[1,2,3]").problem).not.toBeNull();
  });

  it("labels a failure that carried no message rather than dropping it", () => {
    const parsed = parseVitestJson(
      JSON.stringify({ testResults: [{ assertionResults: [{ fullName: "bare", status: "failed" }] }] })
    );
    expect(parsed.failures[0]?.message).toBe("test failed without a failure message");
    expect(parsed.failures[0]?.errorType).toBeNull();
  });
});
