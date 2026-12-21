// Stable failure signatures: the identity of a failure, independent of noise.
import { compareCodeUnits, sha256Hex } from "./canonical.js";
import type { FailureSignature, RawFailure } from "./domain.js";

const SIGNATURE_VERSION = "gatekeeper.failure-signature/v1";

/**
 * Normalizes volatile text out of a failure message so duration, line numbers, absolute paths,
 * timestamps and memory addresses do not create a "new" failure. Redaction runs before this.
 */
export function normalizeFailureMessage(message: string): string {
  return message
    .replace(/\r\n/g, "\n")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<address>")
    .replace(/\b\d{4}-\d{2}-\d{2}T[0-9:.]+Z?/g, "<timestamp>")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s)\b/g, "<duration>")
    .replace(/(?:\/|\.{1,2}\/)(?:[\w.@+-]+\/)+[\w.@+-]*/g, "<path>")
    .replace(/(?<![\w]):\d+:\d+(?![\w])/g, "<location>")
    .replace(/\s+/g, " ")
    .trim();
}

export function createFailureSignature(raw: RawFailure): FailureSignature {
  const testId = raw.testId.trim();
  const message = normalizeFailureMessage(raw.message);
  const errorType = raw.errorType === null ? null : raw.errorType.trim();
  const id = sha256Hex(`${SIGNATURE_VERSION}\u0000${testId}\u0000${errorType ?? ""}\u0000${message}`);
  return { id, testId, errorType, message };
}

export function createFailureSignatures(raws: readonly RawFailure[]): readonly FailureSignature[] {
  const byId = new Map<string, FailureSignature>();
  for (const raw of raws) {
    const signature = createFailureSignature(raw);
    byId.set(signature.id, signature);
  }
  return [...byId.values()].sort((a, b) => compareCodeUnits(a.id, b.id));
}

/** A stable identity for one run's whole failure set, used to detect unstable failures. */
export function failureSetId(signatures: readonly FailureSignature[]): string {
  return sha256Hex([...signatures.map((signature) => signature.id)].sort(compareCodeUnits).join("\n"));
}
