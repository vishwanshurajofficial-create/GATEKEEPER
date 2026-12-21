// HTTP transport for the GitHub REST API. Injected fetch, bounded retries, no credential logging.
import type { CredentialProvider } from "./auth.js";
import { scrubCredential } from "./auth.js";
import { GitHubApiError } from "./types.js";

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface HttpRequest {
  readonly method: "GET";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Defaults to "follow". Log downloads use "manual" so the token never rides a redirect. */
  readonly redirect?: "follow" | "manual";
}

export type HttpFetcher = (request: HttpRequest) => Promise<HttpResponse>;

/**
 * Joins a base URL and a path with exactly one slash between them, using index walks rather than
 * `/\/+$/`-style regexes: a backtracking pattern is super-linear on a URL with many trailing slashes,
 * and this runs before every request.
 */
export function joinUrl(baseUrl: string, path: string): string {
  let baseEnd = baseUrl.length;
  while (baseEnd > 0 && baseUrl[baseEnd - 1] === "/") baseEnd -= 1;
  let pathStart = 0;
  while (pathStart < path.length && path[pathStart] === "/") pathStart += 1;
  return `${baseUrl.slice(0, baseEnd)}/${path.slice(pathStart)}`;
}

export interface TransportOptions {
  readonly baseUrl: string;
  readonly credentials: CredentialProvider;
  readonly fetcher: HttpFetcher;
  /** Total attempts including the first. A real run needs at most a handful. */
  readonly maxAttempts?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxBodyBytes?: number;
}

export const GITHUB_API_BASE = "https://api.github.com";
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;

/** fetch() adapter. Only this function keeps the token, and only for the duration of a request. */
export const nodeFetch: HttpFetcher = async (request) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    redirect: request.redirect ?? "follow"
  });
  const body = await response.text();
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return { status: response.status, headers, body };
};

function retryAfterMs(headers: Readonly<Record<string, string>>, attempt: number): number {
  const retryAfter = headers["retry-after"];
  if (retryAfter !== undefined) {
    const seconds = Number.parseInt(retryAfter, 10);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 60_000);
    }
  }
  const remaining = headers["x-ratelimit-remaining"];
  const reset = headers["x-ratelimit-reset"];
  if (remaining === "0" && reset !== undefined) {
    const resetSeconds = Number.parseInt(reset, 10);
    if (Number.isFinite(resetSeconds)) {
      const waitMs = resetSeconds * 1000 - Date.now();
      if (waitMs > 0) {
        return Math.min(waitMs, 60_000);
      }
    }
  }
  return Math.min(250 * 2 ** attempt, 8_000);
}

function isRateLimited(status: number, headers: Readonly<Record<string, string>>): boolean {
  if (status === 429) {
    return true;
  }
  // GitHub returns 403 for both "forbidden" and "rate limited"; the body distinguishes them.
  return status === 403 && (headers["x-ratelimit-remaining"] === "0" || headers["retry-after"] !== undefined);
}

function codeForStatus(status: number, headers: Readonly<Record<string, string>>, body: string): GitHubApiError {
  const rateLimited = isRateLimited(status, headers) || /rate limit/i.test(body);
  const retryHeader = headers["retry-after"];
  const retrySeconds = retryHeader === undefined ? null : Number.parseInt(retryHeader, 10) || null;
  if (rateLimited) {
    return new GitHubApiError("rate_limited", "GitHub API rate limit reached", status, null, retrySeconds);
  }
  if (status === 401) {
    return new GitHubApiError("authentication_failed", "GitHub rejected the credential (401)", status);
  }
  if (status === 403) {
    return new GitHubApiError("access_denied", "GitHub denied this read (403)", status);
  }
  if (status === 404) {
    return new GitHubApiError("not_found", "GitHub reported the resource as not found (404)", status);
  }
  if (status >= 500) {
    return new GitHubApiError("server_error", `GitHub returned a server error (${status})`, status);
  }
  return new GitHubApiError("malformed_response", `unexpected GitHub response status ${status}`, status);
}

export interface Transport {
  get(path: string, options: { readonly json: boolean; readonly follow?: boolean }): Promise<unknown>;
}

export class GitHubTransport implements Transport {
  private readonly maxAttempts: number;
  private readonly maxBodyBytes: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: TransportOptions) {
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * GET a path relative to the API base. The response is parsed JSON when requested, otherwise raw text.
   * `follow: false` uses a manual redirect so a redirected request cannot carry the Authorization header.
   */
  async get(path: string, options: { readonly json: boolean; readonly follow?: boolean }): Promise<unknown> {
    const token = await this.options.credentials.read();
    const url = joinUrl(this.options.baseUrl, path);
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "gatekeeper-github-connector"
    };
    if (token !== null) {
      headers.authorization = `Bearer ${token}`;
    }

    let lastError: GitHubApiError | null = null;
    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      let response: HttpResponse;
      try {
        response = await this.options.fetcher({
          method: "GET",
          url,
          headers,
          redirect: options.follow === false ? "manual" : "follow"
        });
      } catch (error) {
        const detail = scrubCredential(error instanceof Error ? error.message : String(error), token);
        lastError = new GitHubApiError("network_error", `network request to GitHub failed: ${detail}`, null);
        if (attempt + 1 < this.maxAttempts) {
          await this.sleep(retryAfterMs({}, attempt));
          continue;
        }
        throw lastError;
      }

      if (options.follow === false && response.status >= 300 && response.status < 400) {
        // Follow the redirect anonymously: a signed storage URL must never receive our credential.
        return await this.fetchRedirectAnonymously(response);
      }

      if (response.status >= 200 && response.status < 300) {
        if (response.body.length > this.maxBodyBytes) {
          throw new GitHubApiError(
            "malformed_response",
            `GitHub response for ${path} exceeded the ${this.maxBodyBytes} byte cap`,
            response.status
          );
        }
        if (!options.json) {
          return response.body;
        }
        try {
          return JSON.parse(response.body) as unknown;
        } catch {
          throw new GitHubApiError("malformed_response", `GitHub returned a body that is not JSON for ${path}`, response.status);
        }
      }

      lastError = codeForStatus(response.status, response.headers, response.body);
      const retryable =
        lastError.code === "rate_limited" || lastError.code === "server_error" || lastError.code === "network_error";
      if (!retryable || attempt + 1 >= this.maxAttempts) {
        throw lastError;
      }
      await this.sleep(retryAfterMs(response.headers, attempt));
    }
    throw lastError ?? new GitHubApiError("network_error", "GitHub request exhausted its attempts", null);
  }

  private async fetchRedirectAnonymously(response: HttpResponse): Promise<string> {
    const location = response.headers.location;
    if (location === undefined || !/^https:\/\//i.test(location)) {
      throw new GitHubApiError(
        "malformed_response",
        "GitHub log download returned a redirect without an https location",
        response.status
      );
    }
    const followed = await this.options.fetcher({
      method: "GET",
      url: location,
      headers: { "user-agent": "gatekeeper-github-connector" },
      redirect: "manual"
    });
    if (followed.status < 200 || followed.status >= 300) {
      throw new GitHubApiError(
        followed.status === 403 ? "access_denied" : "server_error",
        `signed log download failed with status ${followed.status}`,
        followed.status
      );
    }
    if (followed.body.length > this.maxBodyBytes) {
      throw new GitHubApiError("malformed_response", "log download exceeded the response cap", followed.status);
    }
    return followed.body;
  }
}
