import { describe, expect, it } from "vitest";
import { canonicalDigest, canonicalize, sha256Hex } from "../src/canonical.js";
import { createFailureSignature, createFailureSignatures } from "../src/signature.js";

describe("canonical serialization", () => {
  it("sorts object keys at every depth and drops insignificant whitespace", () => {
    const value = { b: 1, a: { d: [3, { z: 1, y: 2 }], c: "x" } };
    expect(canonicalize(value)).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it("is independent of insertion order", () => {
    const one = { z: 1, a: 2 };
    const two = { a: 2, z: 1 };
    expect(canonicalize(one)).toBe(canonicalize(two));
    expect(canonicalDigest(one)).toBe(canonicalDigest(two));
  });

  it("preserves array order, which is significant", () => {
    expect(canonicalize([1, 2])).not.toBe(canonicalize([2, 1]));
  });

  it("rejects non-finite numbers instead of emitting invalid JSON", () => {
    expect(() => canonicalize({ a: Number.NaN })).toThrow(/non-finite/);
  });

  it("rejects values JSON cannot represent", () => {
    expect(() => canonicalize({ a: () => 1 })).toThrow(/unsupported function/);
  });

  it("computes a stable SHA-256 hex digest", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("failure signatures", () => {
  it("ignores volatile text so the same failure keeps one identity", () => {
    const a = createFailureSignature({
      testId: "cart.test.ts > total",
      errorType: "AssertionError",
      message: "expected 19.99 to be 1999 at /Users/me/repo/src/cart.ts:12:9 (took 34ms)"
    });
    const b = createFailureSignature({
      testId: "cart.test.ts > total",
      errorType: "AssertionError",
      message: "expected 19.99 to be 1999 at /Users/other/work/src/cart.ts:88:3 (took 512ms)"
    });
    expect(a.id).toBe(b.id);
    expect(a.id).toHaveLength(64);
  });

  it("distinguishes a different failing test or error type", () => {
    const base = createFailureSignature({ testId: "a", errorType: "Error", message: "boom" });
    expect(createFailureSignature({ testId: "b", errorType: "Error", message: "boom" }).id).not.toBe(base.id);
    expect(createFailureSignature({ testId: "a", errorType: "TypeError", message: "boom" }).id).not.toBe(base.id);
    expect(createFailureSignature({ testId: "a", errorType: "Error", message: "different" }).id).not.toBe(base.id);
  });

  it("deduplicates repeated signatures and sorts them by id", () => {
    const list = createFailureSignatures([
      { testId: "z", errorType: "Error", message: "x" },
      { testId: "z", errorType: "Error", message: "x" },
      { testId: "a", errorType: "Error", message: "y" }
    ]);
    expect(list).toHaveLength(2);
    const ids = list.map((entry) => entry.id);
    expect([...ids].sort()).toEqual(ids);
  });
});
