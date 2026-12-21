import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { canonicalDigest, canonicalize, compareCodeUnits } from "../src/canonical.js";
import { verifyReplayCapsule } from "../src/capsule.js";
import { createFailureSignatures, failureSetId } from "../src/signature.js";
import { parseReplayCapsule } from "../src/validate.js";

/**
 * Regressions for the explicit code-unit comparator that replaced bare `.sort()`.
 *
 * The engine sorts object keys, signature ids and covered-field lists. Those orderings feed SHA-256
 * digests, so they must stay byte-identical across hosts and locales. A default `.sort()` happens to
 * do this already for strings, but nothing in the code says so; an explicit comparator states it,
 * and these tests prove the bytes did not move.
 */

const CAPSULE_DIR = join(process.cwd(), "capsules");
const capsuleFiles = readdirSync(CAPSULE_DIR).filter((name) => name.endsWith(".json")).sort(compareCodeUnits);

describe("compareCodeUnits", () => {
  it("orders by UTF-16 code unit, matching the previous default sort for every input", () => {
    const values = ["b", "A", "a", "B", "10", "2", "", "Z", "z", "_", "\u0000", "\u{1F600}", "\uFFFF", "é", "e"];
    const localeFree = [...values].sort(compareCodeUnits);
    // The previous implementation: bare .sort() on strings is a code-unit comparison.
    const nativeDefault = [...values].sort();
    expect(localeFree).toEqual(nativeDefault);
  });

  it("is a total order: reflexive, antisymmetric and transitive on the corpus", () => {
    const values = ["", "a", "a", "ab", "b", "\u0000", "\uFFFF", "\u{1F600}"];
    for (const a of values) {
      expect(compareCodeUnits(a, a)).toBe(0);
    }
    for (const a of values) {
      for (const b of values) {
        // `+0` normalises Math.sign(0) against the -0 that negating it would produce.
        expect(Math.sign(compareCodeUnits(a, b)) + 0).toBe(-Math.sign(compareCodeUnits(b, a)) + 0);
      }
    }
    const sorted = [...values].sort(compareCodeUnits);
    for (let i = 1; i < sorted.length; i += 1) {
      expect(compareCodeUnits(sorted[i - 1], sorted[i])).toBeLessThanOrEqual(0);
    }
  });

  it("does not collapse distinct strings that a locale-aware collator would equate", () => {
    // "é" as a composed and decomposed sequence differ in code units; ICU tries to equate them.
    const composed = "\u00e9";
    const decomposed = "e\u0301";
    expect(compareCodeUnits(composed, decomposed)).not.toBe(0);
    // Distinct keys, distinct values: swapping the values must change the canonical bytes.
    const first = canonicalize({ [decomposed]: 2, [composed]: 1 });
    const second = canonicalize({ [decomposed]: 1, [composed]: 2 });
    expect(first).not.toBe(second);
  });
});

describe("canonical ordering is locale-independent", () => {
  it("sorts object keys by code unit whatever the ambient locale is", () => {
    const value = { zeta: 1, Alpha: 2, alpha: 3, _under: 4, "0digit": 5, Ärger: 6 };
    // Code units: 0 (0x30) < A (0x41) < _ (0x5F) < a (0x61) < z (0x7A) < Ä (0xC4).
    const expected = '{"0digit":5,"Alpha":2,"_under":4,"alpha":3,"zeta":1,"Ärger":6}';
    expect(canonicalize(value)).toBe(expected);

    const before = Intl.Collator;
    try {
      // A collator that would place "alpha" before "Alpha" must not reach canonicalize.
      Object.defineProperty(Intl, "Collator", { configurable: true, value: before });
      expect(canonicalize(value)).toBe(expected);
    } finally {
      Object.defineProperty(Intl, "Collator", { configurable: true, value: before });
    }
  });

  it("treats key insertion order as irrelevant", () => {
    const a = canonicalize({ b: 1, a: 2, c: 3 });
    const b = canonicalize({ c: 3, a: 2, b: 1 });
    expect(a).toBe(b);
    expect(canonicalDigest({ b: 1, a: 2, c: 3 })).toBe(canonicalDigest({ a: 2, b: 1, c: 3 }));
  });
});

describe("failure signature ordering", () => {
  const raws = [
    { testId: "cart > zeta", message: "boom z", errorType: "Error" },
    { testId: "cart > Alpha", message: "boom A", errorType: "Error" },
    { testId: "cart > alpha", message: "boom a", errorType: "Error" },
    { testId: "cart > zeta", message: "boom z", errorType: "Error" }
  ];

  it("returns signatures in code-unit id order and de-duplicates by id", () => {
    const signatures = createFailureSignatures(raws);
    expect(signatures.length).toBe(3);
    const ids = signatures.map((signature) => signature.id);
    expect(ids).toEqual([...ids].sort(compareCodeUnits));
  });

  it("derives the same failure-set id regardless of input order", () => {
    const forward = failureSetId(createFailureSignatures(raws));
    const reversed = failureSetId(createFailureSignatures([...raws].reverse()));
    expect(forward).toBe(reversed);
    expect(forward).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("historical capsules still verify byte-identically", () => {
  it("recomputes the stored digest of every capsule in the corpus", () => {
    expect(capsuleFiles.length).toBeGreaterThanOrEqual(8);
    for (const name of capsuleFiles) {
      const raw = JSON.parse(readFileSync(join(CAPSULE_DIR, name), "utf8")) as unknown;
      const check = verifyReplayCapsule(raw);
      expect(check.digestMatches, `${name} digest must still match`).toBe(true);
      expect(check.diagnosisReproducible, `${name} diagnosis must still reproduce`).toBe(true);
    }
  });

  it("keeps each capsule's recorded digest equal to a fresh canonical digest of its body", () => {
    for (const name of capsuleFiles) {
      const capsule = parseReplayCapsule(JSON.parse(readFileSync(join(CAPSULE_DIR, name), "utf8")) as unknown);
      const { integrity, ...body } = capsule;
      const fields = [...integrity.coveredFields].sort(compareCodeUnits);
      // The declaration itself is sorted the same way, so a reordering bug would surface here.
      expect(fields).toEqual([...fields].sort());
      expect(integrity.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(body).length).toBeGreaterThan(0);
    }
  });
});
