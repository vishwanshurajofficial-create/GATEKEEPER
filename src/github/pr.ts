// Pull-request ingestion via GitHub CLI. The `gh` runner is injectable: tests never call GitHub.
// Tokens and credentials are never logged or returned.
import { requireSuccess, type CommandRunner } from "../execution/docker/cli.js";
import { runProcess, type ProcessOutcome } from "../execution/docker/process.js";

export function ghBinary(): string {
  return process.env.GATEKEEPER_GH_BIN ?? "gh";
}

const PR_REF_PATTERN = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/;

export interface PrRef {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
}

/** Parses `OWNER/REPO#NUMBER` and nothing else. No URLs, no shorthand. */
export function parsePrRef(ref: string): PrRef {
  const match = PR_REF_PATTERN.exec(ref);
  if (!match) {
    throw new Error(`invalid PR reference '${ref}': expected OWNER/REPO#NUMBER`);
  }
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

export interface PrMetadata {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly headBranch: string;
  readonly headSha: string;
  readonly headRepositoryUrl: string | null;
  readonly author: string | null;
  readonly title: string;
  readonly state: string;
}

const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;

export async function fetchPrMetadata(
  ref: string,
  options: { readonly ghRunner?: CommandRunner } = {}
): Promise<PrMetadata> {
  const { owner, repo, number } = parsePrRef(ref);
  const gh = options.ghRunner ?? defaultGhRunner;
  const specRef = `${owner}/${repo}#${number}`;
  const fields =
    "number,url,baseRefName,baseRefOid,headRefName,headRefOid,author,title,state,headRepositoryOwner,headRepository";
  const stdout = await requireSuccess(
    gh,
    ["pr", "view", String(number), "--repo", `${owner}/${repo}`, `--json=${fields}`],
    60_000,
    `gh pr view ${specRef}`
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`gh returned invalid JSON for ${specRef}`);
  }
  const record = parsed as Record<string, unknown>;
  const baseSha = record.baseRefOid;
  const headSha = record.headRefOid;
  if (typeof baseSha !== "string" || !FULL_SHA_PATTERN.test(baseSha)) {
    throw new Error(`PR ${specRef}: base commit SHA is missing or not a full 40-character SHA`);
  }
  if (typeof headSha !== "string" || !FULL_SHA_PATTERN.test(headSha)) {
    throw new Error(`PR ${specRef}: head commit SHA is missing or not a full 40-character SHA`);
  }
  const author = record.author;
  const authorLogin =
    author && typeof author === "object" && "login" in author
      ? String((author as { readonly login: unknown }).login)
      : null;
  const repository = record.repository;
  const headRepository = record.headRepository;
  const headRepositoryOwner = record.headRepositoryOwner;
  const headRepositoryUrl =
    headRepository && typeof headRepository === "object" && "html_url" in headRepository
      ? String((headRepository as { readonly html_url: unknown }).html_url)
      : headRepositoryOwner && typeof headRepositoryOwner === "object" && "login" in headRepositoryOwner
      ? `https://github.com/${String((headRepositoryOwner as { readonly login: unknown }).login)}/${repo}`
      : null;
  const repositoryUrl =
    repository && typeof repository === "object" && "html_url" in repository
      ? String((repository as { readonly html_url: unknown }).html_url)
      : `https://github.com/${owner}/${repo}`;
  return {
    owner,
    repo,
    number,
    url: typeof record.url === "string" ? record.url : `${repositoryUrl}/pull/${number}`,
    baseBranch: typeof record.baseRefName === "string" ? record.baseRefName : "",
    baseSha,
    headBranch: typeof record.headRefName === "string" ? record.headRefName : "",
    headSha,
    headRepositoryUrl,
    author: authorLogin,
    title: typeof record.title === "string" ? record.title : "",
    state: typeof record.state === "string" ? record.state : ""
  };
}

async function defaultGhRunner(argv: readonly string[], timeoutMs: number): Promise<ProcessOutcome> {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1"
  };
  if (process.env.HOME) env.HOME = process.env.HOME;
  if (process.env.GH_CONFIG_DIR) env.GH_CONFIG_DIR = process.env.GH_CONFIG_DIR;
  return runProcess([ghBinary(), ...argv], { timeoutMs, env });
}
