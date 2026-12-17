// Shape checks for untrusted GitHub payloads. Anything unexpected is a malformed_response, never a guess.
import { ValidationError } from "../validate.js";
import { GitHubApiError, isFullSha } from "./types.js";

export function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GitHubApiError("malformed_response", `${field} is not a JSON object`, null);
  }
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new GitHubApiError("malformed_response", `${field} is not a JSON array`, null);
  }
  return value;
}

export function asString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new GitHubApiError("malformed_response", `${field} is not a string`, null);
  }
  return value;
}

export function asNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new GitHubApiError("malformed_response", `${field} is not a number`, null);
  }
  return value;
}

export function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A commit id from the API must be a full 40 character SHA. An abbreviated one cannot be prepared. */
export function asFullSha(value: unknown, field: string): string {
  if (!isFullSha(value)) {
    throw new GitHubApiError(
      "malformed_response",
      `${field} is not a full 40 character commit SHA: ${JSON.stringify(value)}`,
      null
    );
  }
  return value;
}

export function asIsoTimestamp(value: unknown, field: string): string {
  const text = asString(value, field);
  if (Number.isNaN(Date.parse(text))) {
    throw new GitHubApiError("malformed_response", `${field} is not an ISO-8601 timestamp`, null);
  }
  return text;
}

/** Wraps a ValidationError so callers see one error type for every untrusted boundary. */
export function rethrowAsApiError(error: unknown): never {
  if (error instanceof ValidationError) {
    throw new GitHubApiError("malformed_response", error.message, null, error.issues.join("; "));
  }
  throw error;
}
