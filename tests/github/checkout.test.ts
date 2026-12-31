import { describe, expect, it } from "vitest";

import { normalizeGithubRemote } from "../../src/github/checkout.js";

const SENTINEL_USER = "sentinel-user-12345";
const SENTINEL_PASS = "sentinel-pass-67890";
const SENTINEL_TOKEN = "sentinel-token-abcde";

function thrownMessage(fn: () => unknown): string {
  try {
    fn();
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function assertNoSecrets(message: string): void {
  expect(message).not.toContain(SENTINEL_USER);
  expect(message).not.toContain(SENTINEL_PASS);
  expect(message).not.toContain(SENTINEL_TOKEN);
}

describe("normalizeGithubRemote credential leakage", () => {
  it("never includes the URL username in an error message", () => {
    const url = `https://${SENTINEL_USER}@github.com/owner/repo.git`;
    const message = thrownMessage(() => normalizeGithubRemote(url));
    assertNoSecrets(message);
    expect(message).toContain("userinfo");
  });

  it("never includes the URL password in an error message", () => {
    const url = `https://user:${SENTINEL_PASS}@github.com/owner/repo.git`;
    const message = thrownMessage(() => normalizeGithubRemote(url));
    assertNoSecrets(message);
    expect(message).toContain("userinfo");
  });

  it("never includes both username and password in an error message", () => {
    const url = `https://${SENTINEL_USER}:${SENTINEL_PASS}@github.com/owner/repo.git`;
    const message = thrownMessage(() => normalizeGithubRemote(url));
    assertNoSecrets(message);
    expect(message).toContain("userinfo");
  });

  it("never includes a query-string token in an error message", () => {
    const url = `https://github.com/owner/repo.git?token=${SENTINEL_TOKEN}`;
    const message = thrownMessage(() => normalizeGithubRemote(url));
    assertNoSecrets(message);
    expect(message).toContain("query string");
  });

  it("never includes a URL fragment token in an error message", () => {
    const url = `https://github.com/owner/repo.git#${SENTINEL_TOKEN}`;
    const message = thrownMessage(() => normalizeGithubRemote(url));
    assertNoSecrets(message);
    expect(message).toContain("fragment");
  });

  it("never includes secrets in a truly unparseable-URL error message", () => {
    const url = `not-a-url ${SENTINEL_TOKEN}`;
    const message = thrownMessage(() => normalizeGithubRemote(url));
    assertNoSecrets(message);
    expect(message).toContain("invalid remote URL");
  });

  it("still accepts and normalizes a safe URL", () => {
    expect(normalizeGithubRemote("https://github.com/owner/repo.git")).toBe(
      "https://github.com/owner/repo.git"
    );
  });
});
