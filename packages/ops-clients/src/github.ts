import { z } from "zod";
import {
  bearer,
  fetchJson,
  UpstreamError,
  type Fetch,
} from "@shepherdjerred/ops-clients/http.ts";
import { postGraphql } from "@shepherdjerred/ops-clients/graphql.ts";
import * as schemas from "@shepherdjerred/ops-clients/github-schemas.ts";

export type GitHubReleaseNote = ReturnType<typeof schemas.toGitHubReleaseNote>;
export type OpenPullRequest = ReturnType<typeof schemas.toOpenPullRequest>;
export type MergedPullRequest = ReturnType<typeof schemas.toMergedPullRequest>;
export type Commit = ReturnType<typeof schemas.toCommit>;
export type BranchHead = ReturnType<typeof schemas.toBranchHead>;
export type IssueBody = ReturnType<typeof schemas.toOpenIssue>;
export type PullRequestBody = ReturnType<typeof schemas.toPullRequestBody>;
export type CommitComparison = ReturnType<typeof schemas.toCommitComparison>;
export type GitHubRepoInfo = ReturnType<typeof schemas.toGitHubRepoInfo>;

const GITHUB_API_URL = "https://api.github.com";
const GITHUB_GRAPHQL_URL = `${GITHUB_API_URL}/graphql`;
const MAX_PAGES = 20;
const RELEASES_PER_PAGE = 100;
const DEFAULT_RETRY_DELAY_MS = 400;
const DEFAULT_MAX_TAGS = 200;
const DEFAULT_RAW_FILE_MAX_BYTES = 512 * 1024;
const RAW_FILE_TIMEOUT_MS = 15_000;
const TRANSIENT_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

export type AuthorKind = "user" | "bot";
export type Author = { login: string; kind: AuthorKind } | undefined;
export type CheckRollup = BranchHead["checks"];
export type RateLimitWindow = {
  limit: number;
  remaining: number;
  used: number;
  resetAt: string;
  cost?: number;
};
export type GitHubReleaseHistory = {
  readonly releases: GitHubReleaseNote[];
  readonly complete: boolean;
  readonly failedAtPage?: number;
  readonly errorMessage?: string;
};
type GitHubReleaseLookup = {
  owner: string;
  name: string;
  maxPages?: number;
  pageSize?: number;
};

const repoBasePath = (owner: string, name: string) =>
  `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const isNotFoundError = (error: unknown) =>
  error instanceof UpstreamError && error.status === 404;

function isTransientError(error: unknown): boolean {
  if (error instanceof UpstreamError) {
    return (
      error.status !== undefined && TRANSIENT_HTTP_STATUSES.has(error.status)
    );
  }
  return error instanceof Error && !(error instanceof SyntaxError);
}

async function readTextWithByteLimit(
  response: Response,
  maxBytes: number,
): Promise<string | undefined> {
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null && Number(lengthHeader) > maxBytes) {
    await response.body?.cancel();
    return;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength > maxBytes
    ? undefined
    : new TextDecoder().decode(bytes);
}

/** Read-only GitHub GraphQL + REST client for repository and upstream delta reads. */
export class GitHubClient {
  readonly #owner: string;
  readonly #name: string;
  readonly #token: () => Promise<string>;
  readonly #fetch: Fetch;
  readonly #retryDelayMs: number;

  constructor(options: {
    owner: string;
    name: string;
    token: () => Promise<string>;
    fetch?: Fetch;
    retryDelayMs?: number;
  }) {
    this.#owner = options.owner;
    this.#name = options.name;
    this.#token = options.token;
    this.#fetch = options.fetch ?? fetch;
    this.#retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  }

  #repository(): { owner: string; name: string } {
    return { owner: this.#owner, name: this.#name };
  }

  async #query<T extends z.ZodType>(
    query: string,
    variables: Record<string, unknown>,
    schema: T,
  ): Promise<z.infer<T>> {
    return await postGraphql(
      this.#fetch,
      {
        upstream: "github",
        url: GITHUB_GRAPHQL_URL,
        headers: bearer(await this.#token()),
        query,
        variables,
      },
      schema,
    );
  }

  async #restGet<T extends z.ZodType>(
    path: string,
    schema: T,
    captureHeaders?: (headers: Headers) => void,
  ): Promise<z.infer<T>> {
    const token = await this.#token();
    const request: Fetch =
      captureHeaders === undefined
        ? this.#fetch
        : async (url, init) => {
            const response = await this.#fetch(url, init);
            captureHeaders(response.headers);
            return response;
          };
    return await fetchJson(
      request,
      {
        upstream: "github",
        url: `${GITHUB_API_URL}${path}`,
        init: {
          headers: {
            accept: "application/vnd.github+json",
            ...bearer(token),
          },
        },
      },
      schema,
    );
  }

  async #withTransientRetry<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientError(error)) {
        throw error;
      }
      if (this.#retryDelayMs > 0) {
        await sleep(this.#retryDelayMs);
      }
      return await operation();
    }
  }

  async #restGetWithRetry<T extends z.ZodType>(
    path: string,
    schema: T,
    captureHeaders?: (headers: Headers) => void,
  ): Promise<z.infer<T>> {
    return await this.#withTransientRetry(() =>
      this.#restGet(path, schema, captureHeaders),
    );
  }

  async #restGetOrUndefined<T extends z.ZodType>(
    path: string,
    schema: T,
  ): Promise<z.infer<T> | undefined> {
    try {
      return await this.#restGetWithRetry(path, schema);
    } catch (error) {
      if (isNotFoundError(error)) {
        return;
      }
      throw error;
    }
  }

  async openPullRequests(): Promise<OpenPullRequest[]> {
    const results: OpenPullRequest[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const data: z.infer<typeof schemas.OpenPullRequestsResponseSchema> =
        await this.#query(
          schemas.OPEN_PULL_REQUESTS,
          { ...this.#repository(), after },
          schemas.OpenPullRequestsResponseSchema,
        );
      const { nodes, pageInfo } = data.repository.pullRequests;
      results.push(...nodes.map((pr) => schemas.toOpenPullRequest(pr)));
      if (!pageInfo.hasNextPage) {
        return results;
      }
      after = pageInfo.endCursor;
    }
    throw new Error(
      `GitHub open pull requests exceeded ${String(MAX_PAGES)} pages`,
    );
  }

  /**
   * Pull requests merged at or after `since`. Walks merged PRs by update
   * time, newest first, and stops at the first one last updated before
   * `since` (a PR cannot be merged after its last update).
   */
  async mergedPullRequests(since: Date): Promise<MergedPullRequest[]> {
    const sinceMs = since.getTime();
    const results: MergedPullRequest[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const data: z.infer<typeof schemas.MergedPullRequestsResponseSchema> =
        await this.#query(
          schemas.MERGED_PULL_REQUESTS,
          { ...this.#repository(), after },
          schemas.MergedPullRequestsResponseSchema,
        );
      const { nodes, pageInfo } = data.repository.pullRequests;
      for (const pr of nodes) {
        if (Date.parse(pr.updatedAt) < sinceMs) {
          return results;
        }
        if (pr.mergedAt !== null && Date.parse(pr.mergedAt) >= sinceMs) {
          results.push(schemas.toMergedPullRequest(pr, pr.mergedAt));
        }
      }
      if (!pageInfo.hasNextPage) {
        return results;
      }
      after = pageInfo.endCursor;
    }
    throw new Error(
      `GitHub merged pull requests exceeded ${String(MAX_PAGES)} pages`,
    );
  }

  /** Commits on `branch` since `since` that touched `path`. */
  async commitsTouching(input: {
    branch: string;
    path: string;
    since: Date;
  }): Promise<Commit[]> {
    const results: Commit[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const data: z.infer<typeof schemas.PathHistoryResponseSchema> =
        await this.#query(
          schemas.PATH_HISTORY,
          {
            ...this.#repository(),
            ref: `refs/heads/${input.branch}`,
            path: input.path,
            since: input.since.toISOString(),
            after,
          },
          schemas.PathHistoryResponseSchema,
        );
      if (data.repository.ref === null) {
        throw new Error(`GitHub branch ${input.branch} does not exist`);
      }
      const { nodes, pageInfo } = data.repository.ref.target.history;
      results.push(...nodes.map((commit) => schemas.toCommit(commit)));
      if (!pageInfo.hasNextPage) {
        return results;
      }
      after = pageInfo.endCursor;
    }
    throw new Error(`GitHub path history exceeded ${String(MAX_PAGES)} pages`);
  }

  /** The head commit of a branch with its combined check state. */
  async branchHead(branch: string): Promise<BranchHead> {
    const data = await this.#query(
      schemas.BRANCH_HEAD,
      { ...this.#repository(), ref: `refs/heads/${branch}` },
      schemas.BranchHeadResponseSchema,
    );
    return schemas.toBranchHead(data, branch);
  }

  /** The single open issue in this repository whose title is exactly `title`. */
  async openIssueByTitle(title: string): Promise<IssueBody> {
    const data = await this.#query(
      schemas.ISSUE_SEARCH,
      {
        query: `repo:${this.#owner}/${this.#name} is:issue is:open in:title "${title}"`,
      },
      schemas.IssueSearchResponseSchema,
    );
    return schemas.toOpenIssue(data, title);
  }

  /** GraphQL and REST core rate limit windows for the configured token. */
  async rateLimits(): Promise<{
    graphql: RateLimitWindow;
    core: RateLimitWindow;
  }> {
    const [graphqlData, restData] = await Promise.all([
      this.#query(
        schemas.GRAPHQL_RATE_LIMIT,
        {},
        schemas.GraphqlRateLimitSchema,
      ),
      this.#restGet("/rate_limit", schemas.RestRateLimitSchema),
    ]);
    return schemas.toRateLimits(graphqlData, restData);
  }

  /** Read one pull request's full body and head branch. */
  async pullRequestBody(number: number): Promise<PullRequestBody> {
    const data = await this.#query(
      schemas.PULL_REQUEST_BODY,
      { ...this.#repository(), number },
      schemas.PullRequestBodySchema,
    );
    return schemas.toPullRequestBody(data, number);
  }

  /** Published releases of an upstream repository, newest pages first. */
  async releasesBetween(
    input: GitHubReleaseLookup,
  ): Promise<GitHubReleaseNote[]> {
    const history = await this.releasesBetweenWithCoverage(input);
    return history.releases;
  }

  async releasesBetweenWithCoverage(
    input: GitHubReleaseLookup,
  ): Promise<GitHubReleaseHistory> {
    const maxPages = Math.min(Math.max(input.maxPages ?? 3, 1), MAX_PAGES);
    const pageSize = Math.min(
      Math.max(input.pageSize ?? RELEASES_PER_PAGE, 1),
      RELEASES_PER_PAGE,
    );
    const PageSchema = z.array(schemas.RestReleaseSchema);
    const releases: GitHubReleaseNote[] = [];
    const base = `${repoBasePath(input.owner, input.name)}/releases`;
    for (let page = 1; page <= maxPages; page += 1) {
      const pagination = { link: "" };
      let items: z.infer<typeof PageSchema>;
      try {
        items = await this.#restGetWithRetry(
          `${base}?per_page=${String(pageSize)}&page=${String(page)}`,
          PageSchema,
          (headers) => {
            pagination.link = headers.get("link") ?? "";
          },
        );
      } catch (error) {
        if (page === 1) {
          throw error;
        }
        return {
          releases,
          complete: false,
          failedAtPage: page,
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
      releases.push(
        ...items
          .filter((release) => !release.draft)
          .map((release) => schemas.toGitHubReleaseNote(release)),
      );
      if (!/;\s*rel="next"(?:\s*[,;]|\s*$)/u.test(pagination.link)) {
        return { releases, complete: true };
      }
    }
    return { releases, complete: false };
  }

  /** Read a single published release by exact tag, returning `undefined` on 404 or draft. */
  async releaseByTag(input: {
    owner: string;
    name: string;
    tag: string;
  }): Promise<GitHubReleaseNote | undefined> {
    const path = `${repoBasePath(input.owner, input.name)}/releases/tags/${encodeURIComponent(input.tag)}`;
    const release = await this.#restGetOrUndefined(
      path,
      schemas.RestReleaseSchema,
    );
    if (release === undefined || release.draft) {
      return;
    }
    return schemas.toGitHubReleaseNote(release);
  }

  /** List matching tag names with `refs/tags/` stripped, returning `[]` on 404. */
  async matchingTags(input: {
    owner: string;
    name: string;
    prefix?: string;
    maxTags?: number;
  }): Promise<string[]> {
    const suffix =
      input.prefix !== undefined && input.prefix !== ""
        ? `/${encodeURIComponent(input.prefix)}`
        : "";
    const path = `${repoBasePath(input.owner, input.name)}/git/matching-refs/tags${suffix}`;
    const refs = await this.#restGetOrUndefined(
      path,
      z.array(schemas.RestGitRefSchema),
    );
    if (refs === undefined) {
      return [];
    }
    const maxTags = Math.max(input.maxTags ?? DEFAULT_MAX_TAGS, 0);
    return refs
      .slice(0, maxTags)
      .map((entry) => entry.ref.replace(/^refs\/tags\//u, ""));
  }

  /** Fetch raw file text from a repository, returning `undefined` on 404 or when exceeding `maxBytes`. */
  async rawRepoFile(input: {
    owner: string;
    name: string;
    path: string;
    ref?: string;
    maxBytes?: number;
  }): Promise<string | undefined> {
    const encodedPath = input.path
      .replace(/^\/+/u, "")
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    const refQuery =
      input.ref !== undefined && input.ref !== ""
        ? `?ref=${encodeURIComponent(input.ref)}`
        : "";
    const url = `${GITHUB_API_URL}${repoBasePath(input.owner, input.name)}/contents/${encodedPath}${refQuery}`;
    const maxBytes = input.maxBytes ?? DEFAULT_RAW_FILE_MAX_BYTES;
    return await this.#withTransientRetry(async () => {
      const response = await this.#fetch(url, {
        headers: {
          accept: "application/vnd.github.raw+json",
          ...bearer(await this.#token()),
        },
        signal: AbortSignal.timeout(RAW_FILE_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404) {
          return;
        }
        throw new UpstreamError(
          "github",
          `HTTP ${String(response.status)}`,
          response.status,
        );
      }
      return await readTextWithByteLimit(response, maxBytes);
    });
  }

  /** Read canonical repository metadata (follows transfers/renames), returning `undefined` on 404. */
  async repoInfo(input: {
    owner: string;
    name: string;
  }): Promise<GitHubRepoInfo | undefined> {
    const path = repoBasePath(input.owner, input.name);
    const data = await this.#restGetOrUndefined(
      path,
      schemas.RestRepoMetaSchema,
    );
    return data === undefined ? undefined : schemas.toGitHubRepoInfo(data);
  }

  /** Compare `base...head` commits on an upstream GitHub repository. */
  async compareCommits(input: {
    owner: string;
    name: string;
    base: string;
    head: string;
  }): Promise<CommitComparison> {
    const path = `${repoBasePath(input.owner, input.name)}/compare/${encodeURIComponent(input.base)}...${encodeURIComponent(input.head)}`;
    return schemas.toCommitComparison(
      await this.#restGet(path, schemas.RestCompareSchema),
    );
  }
}
