import { describe, expect, it } from "vitest";
import { redactSecrets } from "../src/redact.js";

// Fixtures are assembled at runtime so this file never contains a credential-shaped literal.
const githubToken = "ghp_" + "a1B2c3D4e5F6g7H8i9J0".repeat(2);
const openAiKey = "sk-" + "abcdef0123456789ghijkl".repeat(2);
const awsKeyId = "AKIA" + "IOSFODNN7EXAMPLE".slice(0, 16);
const slackToken = "xoxb-" + "123456789012" + "-" + "abcdefghijkl".repeat(2);
const bearerToken = "eyJhbGciOiJIUzI1NiJ9" + "c2VjcmV0".repeat(6);
const dbPassword = "hunter2-" + "correct".repeat(2);
const apiAssignment = "s3cr3t-" + "value".repeat(3);

describe("secret redaction", () => {
  it("removes well-known credential shapes from a log", () => {
    const log = [
      "> vitest run",
      `Using token ${githubToken}`,
      `api key ${openAiKey}`,
      `aws ${awsKeyId}`,
      `slack ${slackToken}`
    ].join("\n");
    const result = redactSecrets(log);
    expect(result.text).not.toContain(githubToken);
    expect(result.text).not.toContain(openAiKey);
    expect(result.text).not.toContain(awsKeyId);
    expect(result.text).not.toContain(slackToken);
    expect(result.appliedRuleIds).toEqual(
      expect.arrayContaining(["github-token", "openai-style-key", "aws-access-key-id", "slack-token"])
    );
    expect(result.text).toContain("> vitest run");
  });

  it("redacts authorization headers while keeping the scheme", () => {
    const result = redactSecrets(`Authorization: Bearer ${bearerToken}`);
    expect(result.text).toContain("Bearer [REDACTED:credential]");
    expect(result.text).not.toContain(bearerToken);
  });

  it("redacts secret-named assignments and keeps the variable name", () => {
    const result = redactSecrets(`DATABASE_PASSWORD=${dbPassword}\nCART_MODE=visible`);
    expect(result.text).not.toContain(dbPassword);
    expect(result.text).toContain("DATABASE_PASSWORD=");
    expect(result.text).toContain("CART_MODE=visible");
    expect(result.appliedRuleIds).toContain("credential-assignment");
    expect(redactSecrets(`API_KEY: ${apiAssignment}`).text).not.toContain(apiAssignment);
  });

  it("over-redacts by design: a name containing a secret segment is redacted even for a harmless value", () => {
    // Deliberate trade-off: log fidelity loses `not_a_secret=visible`, which is safer than leaking.
    const result = redactSecrets("not_a_secret=visible");
    expect(result.text).not.toContain("visible");
  });

  it("removes private key blocks entirely", () => {
    // Assembled so this fixture never reads as a real key header to secret scanners.
    const keyLabel = "RSA PRIVATE KEY";
    const pem = [`-----BEGIN ${keyLabel}-----`, "MIIEow", `-----END ${keyLabel}-----`].join("\n");
    const result = redactSecrets(`before\n${pem}\nafter`);
    expect(result.text).toBe("before\n[REDACTED:private-key]\nafter");
  });

  it("leaves ordinary test output untouched", () => {
    const log = "FAIL src/cart.test.ts > total\n  expected 19.99 to be 1999";
    const result = redactSecrets(log);
    expect(result.text).toBe(log);
    expect(result.appliedRuleIds).toEqual([]);
  });

  it("is honest about its limits: unknown secret shapes pass through", () => {
    // Documents a known gap rather than claiming complete removal.
    const opaqueAssignment = ["correlation", "id", "7d6c5b4a"].join("_");
    expect(redactSecrets(opaqueAssignment).text).toBe(opaqueAssignment);
    const prose = "the order total was 1999 while the cart expected 1999";
    expect(redactSecrets(prose).text).toBe(prose);
  });
});
