// Best-effort secret redaction for text that reaches a capsule.
import type { RedactionPolicy } from "./domain.js";

interface RedactionRule {
  readonly id: string;
  readonly pattern: RegExp;
  readonly replacement: string;
}

// Applied in order. Each rule's `id` is recorded in the capsule policy so a reader knows what ran.
const RULES: readonly RedactionRule[] = [
  {
    id: "private-key-block",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED:private-key]"
  },
  { id: "aws-access-key-id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: "[REDACTED:aws-key-id]" },
  { id: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED:github-token]" },
  { id: "openai-style-key", pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED:api-key]" },
  { id: "slack-token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, replacement: "[REDACTED:slack-token]" },
  {
    id: "authorization-header",
    pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
    replacement: "$1 [REDACTED:credential]"
  },
  {
    id: "credential-assignment",
    pattern: /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY)[A-Za-z0-9_]*)\s*[=:]\s*["']?([^\s"',;]{6,})["']?/gi,
    replacement: "$1=[REDACTED:credential]"
  }
];

export interface RedactionResult {
  readonly text: string;
  readonly appliedRuleIds: readonly string[];
}

export function redactSecrets(text: string): RedactionResult {
  let output = text;
  const applied: string[] = [];
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    const next = output.replace(rule.pattern, rule.replacement);
    if (next !== output) {
      applied.push(rule.id);
      output = next;
    }
  }
  return { text: output, appliedRuleIds: applied };
}

export const REDACTION_POLICY: RedactionPolicy = {
  id: "gatekeeper-redaction/v1",
  patterns: RULES.map((rule) => rule.id),
  note:
    "Regex patterns matched against test output before it is persisted. Redaction is best-effort, not a guarantee: it catches well-known credential shapes and secret-named assignments, and can miss unknown formats, split values or encoded secrets. Never place a real credential in test output and rely on this policy."
};
