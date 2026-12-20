import { describe, expect, it } from "vitest";
import { GitHubTransport, joinUrl, type HttpFetcher, type HttpRequest, type HttpResponse } from "../../src/github/transport.js";
import { GitHubApiError } from "../../src/github/types.js";
import { staticCredentialProvider } from "../../src/github/auth.js";
import { pathOf, response, scriptedFetcher, PR_PATH } from "./fixtures.js";

const TOKEN = "ghp_FAKE0000000000000000000000000000000000";

function transportWith(fetcher: HttpFetcher, token: string | null = TOKEN) {
  return new GitHubTransport({
    baseUrl: "https://api.github.com",
    credentials: staticCredentialProvider(token),
    fetcher,
    maxAttempts: 3,
    sleep: async () => undefined
  });
}

describe("joinUrl", () => {
  it("puts exactly one slash between base and path", () => {
    expect(joinUrl("https://api.github.com", "/repos/x/y")).toBe("https://api.github.com/repos/x/y");
    expect(joinUrl("https://api.github.com/", "repos/x/y")).toBe("https://api.github.com/repos/x/y");
    expect(joinUrl("https://api.github.com", "repos/x/y")).toBe("https://api.github.com/repos/x/y");
  });

  it("is linear on a base with many trailing slashes (the old regex was super-linear)", () => {
    const base = `https://api.github.com${"/".repeat(20_000)}`;
    const started = Date.now();
    expect(joinUrl(base, "repos/x/y")).toBe("https://api.github.com/repos/x/y");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("handles an empty path and an empty base without inventing a segment", () => {
    expect(joinUrl("https://api.github.com", "")).toBe("https://api.github.com/");
    expect(joinUrl("", "/repos")).toBe("/repos");
  });
});

describe("github transport", () => {
  it("sends the credential only on the API request", async () => {
    const { fetcher, requests } = scriptedFetcher({ [PR_PATH]: response(200, { ok: true }) });
    await transportWith(fetcher).get(PR_PATH, { json: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]?.url).toBe(`https://api.github.com${PR_PATH}`);
  });

  it("omits the credential header when no token is configured", async () => {
    const { fetcher, requests } = scriptedFetcher({ [PR_PATH]: response(200, { ok: true }) });
    await transportWith(fetcher, null).get(PR_PATH, { json: true });
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });

  it("maps 401 to authentication_failed and does not retry", async () => {
    const { fetcher, requests } = scriptedFetcher({ [PR_PATH]: response(401, { message: "Bad credentials" }) });
    await expect(transportWith(fetcher).get(PR_PATH, { json: true })).rejects.toMatchObject({
      code: "authentication_failed"
    });
    expect(requests).toHaveLength(1);
  });

  it("maps 403 without rate-limit headers to access_denied", async () => {
    const { fetcher } = scriptedFetcher({ [PR_PATH]: response(403, { message: "Resource not accessible" }) });
    await expect(transportWith(fetcher).get(PR_PATH, { json: true })).rejects.toMatchObject({ code: "access_denied" });
  });

  it("maps 404 to not_found", async () => {
    const { fetcher } = scriptedFetcher({ [PR_PATH]: response(404, { message: "Not Found" }) });
    await expect(transportWith(fetcher).get(PR_PATH, { json: true })).rejects.toMatchObject({ code: "not_found" });
  });

  it("honours retry-after on a rate-limited response and then succeeds", async () => {
    const waits: number[] = [];
    const { fetcher, requests } = scriptedFetcher({
      [PR_PATH]: [
        response(429, { message: "API rate limit exceeded" }, { "retry-after": "2" }),
        response(200, { ok: true })
      ]
    });
    const transport = new GitHubTransport({
      baseUrl: "https://api.github.com",
      credentials: staticCredentialProvider(TOKEN),
      fetcher,
      sleep: async (ms) => {
        waits.push(ms);
      }
    });
    await expect(transport.get(PR_PATH, { json: true })).resolves.toEqual({ ok: true });
    expect(waits).toEqual([2000]);
    expect(requests).toHaveLength(2);
  });

  it("reports rate_limited with the retry-after value once attempts are exhausted", async () => {
    const { fetcher, requests } = scriptedFetcher({
      [PR_PATH]: response(403, { message: "API rate limit exceeded for user" }, { "retry-after": "30" })
    });
    await expect(transportWith(fetcher).get(PR_PATH, { json: true })).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 30
    });
    expect(requests).toHaveLength(3);
  });

  it("retries a 500 and surfaces server_error after the attempt budget", async () => {
    const { fetcher, requests } = scriptedFetcher({ [PR_PATH]: response(500, "upstream exploded") });
    await expect(transportWith(fetcher).get(PR_PATH, { json: true })).rejects.toMatchObject({ code: "server_error" });
    expect(requests).toHaveLength(3);
  });

  it("rejects a body that is not JSON instead of guessing", async () => {
    const { fetcher } = scriptedFetcher({ [PR_PATH]: response(200, "<html>not json</html>") });
    await expect(transportWith(fetcher).get(PR_PATH, { json: true })).rejects.toMatchObject({
      code: "malformed_response"
    });
  });

  it("follows a log redirect without sending the credential", async () => {
    const seen: HttpRequest[] = [];
    const fetcher: HttpFetcher = async (request): Promise<HttpResponse> => {
      seen.push(request);
      if (pathOf(request.url) === PR_PATH) {
        return {
          status: 302,
          headers: { location: "https://storage.example/logs/1?sig=abc" },
          body: ""
        };
      }
      return { status: 200, headers: {}, body: "log line" };
    };
    const body = await transportWith(fetcher).get(PR_PATH, { json: false, follow: false });
    expect(body).toBe("log line");
    expect(seen).toHaveLength(2);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[1]?.url).toBe("https://storage.example/logs/1?sig=abc");
    expect(seen[1]?.headers.authorization).toBeUndefined();
  });

  it("classifies a 4xx outside the named codes as malformed_response", async () => {
    const error = await transportWith(scriptedFetcher({ [PR_PATH]: response(418, "teapot") }).fetcher)
      .get(PR_PATH, { json: true })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubApiError);
    expect((error as GitHubApiError).code).toBe("malformed_response");
    expect((error as GitHubApiError).message).toContain("418");
  });

  it("does not retry an unexpected status", async () => {
    const fetcher = scriptedFetcher({ [PR_PATH]: response(418, "teapot") });
    await transportWith(fetcher.fetcher).get(PR_PATH, { json: true }).catch(() => undefined);
    expect(fetcher.requests).toHaveLength(1);
  });

  it("never echoes the token in an error message", async () => {
    const fetcher: HttpFetcher = async (request) => {
      throw new Error(`connect ECONNREFUSED while calling ${request.url} with Bearer ${TOKEN}`);
    };
    const error = (await transportWith(fetcher)
      .get(PR_PATH, { json: true })
      .catch((caught: unknown) => caught)) as GitHubApiError;
    expect(error).toBeInstanceOf(GitHubApiError);
    expect(error.message).not.toContain(TOKEN);
    expect(error.message).toContain("[REDACTED:github-token]");
  });
});
