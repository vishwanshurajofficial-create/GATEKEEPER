// Canonical JSON and SHA-256 helpers. Same evidence must serialize to the same bytes.
import { createHash } from "node:crypto";

export const CANONICAL_JSON_ID = "gatekeeper.canonical-json/v1" as const;

/**
 * Canonical JSON: object keys sorted by code unit at every depth, no insignificant whitespace,
 * array order preserved, `undefined` object members omitted, `NaN`/`Infinity` rejected.
 * This is a small, documented subset of RFC 8785: it covers the values a capsule contains
 * (strings, finite numbers, booleans, null, arrays, plain objects).
 */
export function canonicalize(value: unknown): string {
  return write(value, []);
}

function write(value: unknown, path: readonly string[]): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError(`canonicalize: non-finite number at ${describe(path)}`);
      }
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new TypeError(`canonicalize: unsupported ${typeof value} at ${describe(path)}`);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => write(item, [...path, String(index)])).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort(compareCodeUnits);
  const members = keys.map((key) => `${JSON.stringify(key)}:${write(record[key], [...path, key])}`);
  return `{${members.join(",")}}`;
}

function describe(path: readonly string[]): string {
  return path.length === 0 ? "$ (root)" : `$.${path.join(".")}`;
}

/**
 * Locale-independent ordering by UTF-16 code unit: exactly what the engine's default
 * `Array.prototype.sort()` does for strings, written explicitly so a host locale can never
 * reorder keys, identifiers or digest inputs.
 */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** Digest of the canonical form of a value. */
export function canonicalDigest(value: unknown): string {
  return sha256Hex(canonicalize(value));
}

export function sha256Bytes(input: Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}
