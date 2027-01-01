import { z } from "zod";
import {
  fetchJson,
  readTextWithByteLimit,
  UpstreamError,
  type Fetch,
} from "@shepherdjerred/ops-clients/http.ts";
import { postGraphql } from "@shepherdjerred/ops-clients/graphql.ts";

export const GITHUB_API_URL = "https://api.github.com";
export const GITHUB_GRAPHQL_URL = `${GITHUB_API_URL}/graphql`;
export const GITHUB_API_VERSION = "2022-11-28";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_PAGES = 20;
const DEFAULT_RAW_FILE_MAX_BYTES = 512 * 1024;

export type GitHubApiHeaderOptions = {
  readonly accept?: string | undefined;
  readonly contentType?: string | undefined;
  readonly userAgent?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
};

/** Standard GitHub REST/GraphQL request headers with API version pinning. */
export function githubApiHeaders(
  token: string | undefined,
  options: GitHubApiHeaderOptions = {},
): Record<string, string> {
  return {
    Accept: options.accept ?? "application/vnd.github+json",
    ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    ...(options.contentType === undefined
      ? {}
      : { "Content-Type": options.contentType }),
    ...(options.userAgent === undefined
      ? {}
      : { "User-Agent": options.userAgent }),
    ...options.headers,
  };
}

/** Resolve a GitHub API path or absolute URL against `baseUrl`. */
export function githubApiUrl(
  pathOrUrl: string,
  baseUrl: string = GITHUB_API_URL,
): string {
  if (/^https?:\/\//iu.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const normalizedBase = baseUrl.replace(/\/+$/u, "");
  const normalizedPath = pathOrUrl.startsWith("/")
    ? pathOrUrl
    : `/${pathOrUrl}`;
  return `${normalizedBase}${normalizedPath}`;
}

/** Encoded `/repos/{owner}/{name}` prefix for GitHub REST paths. */
export function githubRepoBasePath(owner: string, name: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/** Extract the `rel="next"` URL from a GitHub `Link` response header. */
export function parseGitHubNextLink(
  linkHeader: string | null,
): string | undefined {
  if (linkHeader === null || linkHeader === "") {
    return undefined;
  }
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"(?:\s*[,;]|\s*$)/u.exec(part);
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return undefined;
}

function combineSignals(
  timeoutMs: number,
  signal: AbortSignal | undefined,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

export type GitHubRestRequestOptions = {
  readonly path: string;
  readonly token?: string | undefined;
  readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" | undefined;
  readonly body?: unknown;
  readonly baseUrl?: string | undefined;
  readonly accept?: string | undefined;
  readonly userAgent?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly redirect?: "error" | "follow" | "manual" | undefined;
  readonly fetch?: Fetch | undefined;
  readonly onResponse?:
    | ((response: Response) => void | Promise<void>)
    | undefined;
};

function buildRestRequestInit(options: GitHubRestRequestOptions): {
  url: string;
  init: RequestInit;
} {
  const url = githubApiUrl(options.path, options.baseUrl);
  const headers = githubApiHeaders(options.token, {
    accept: options.accept,
    contentType: options.body === undefined ? undefined : "application/json",
    userAgent: options.userAgent,
    headers: options.headers,
  });
  const init: RequestInit = {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
    ...(options.redirect === undefined ? {} : { redirect: options.redirect }),
  };
  return { url, init };
}

/**
 * Issue a raw GitHub REST request with standard headers and a bounded timeout
 * signal. Callers receive the `Response` directly when they need custom status
 * handling, retries, or streaming.
 */
export async function githubRestFetch(
  options: GitHubRestRequestOptions,
): Promise<Response> {
  const fetchImpl = options.fetch ?? fetch;
  const { url, init } = buildRestRequestInit(options);
  const response = await fetchImpl(url, {
    ...init,
    signal: combineSignals(
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      options.signal,
    ),
  });
  if (options.onResponse !== undefined) {
    await options.onResponse(response);
  }
  return response;
}

/**
 * Issue a GitHub REST JSON request and validate the response with Zod.
 * Non-2xx responses and schema mismatches throw `UpstreamError("github", ...)`.
 */
export async function githubRestJson<T extends z.ZodType>(
  options: GitHubRestRequestOptions,
  schema: T,
): Promise<z.infer<T>> {
  const baseFetch = options.fetch ?? fetch;
  const fetchImpl: Fetch =
    options.onResponse === undefined
      ? baseFetch
      : async (input, init) => {
          const response = await baseFetch(input, init);
          await options.onResponse?.(response);
          return response;
        };
  const { url, init } = buildRestRequestInit(options);
  return await fetchJson(
    fetchImpl,
    {
      upstream: "github",
      url,
      init,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
    schema,
  );
}

export type GitHubRestPaginateOptions<T extends z.ZodType> = Omit<
  GitHubRestRequestOptions,
  "method" | "body" | "onResponse"
> & {
  readonly itemSchema: T;
  readonly maxPages?: number | undefined;
  readonly onPage?: ((info: { page: number; url: string }) => void) | undefined;
};

/**
 * Follow GitHub REST `Link: rel="next"` pagination for array endpoints and
 * validate each page with `z.array(itemSchema)`.
 */
export async function githubRestPaginate<T extends z.ZodType>(
  options: GitHubRestPaginateOptions<T>,
): Promise<z.infer<T>[]> {
  const maxPages = Math.max(options.maxPages ?? DEFAULT_MAX_PAGES, 1);
  const PageSchema = z.array(options.itemSchema);
  const items: z.infer<T>[] = [];
  let nextPath: string | undefined = options.path;

  for (let page = 1; nextPath !== undefined && page <= maxPages; page += 1) {
    options.signal?.throwIfAborted();
    const pageUrl = githubApiUrl(nextPath, options.baseUrl);
    options.onPage?.({ page, url: pageUrl });
    let linkHeader: string | null = null;
    const batch = await githubRestJson(
      {
        ...options,
        path: pageUrl,
        onResponse: (response) => {
          linkHeader = response.headers.get("link");
        },
      },
      PageSchema,
    );
    items.push(...batch);
    nextPath = parseGitHubNextLink(linkHeader);
  }

  if (nextPath !== undefined) {
    throw new UpstreamError(
      "github",
      `pagination exceeded ${String(maxPages)} pages`,
    );
  }
  return items;
}

export type GitHubRawRepoFileOptions = {
  readonly owner: string;
  readonly name: string;
  readonly path: string;
  readonly token?: string | undefined;
  readonly ref?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly baseUrl?: string | undefined;
  readonly fetch?: Fetch | undefined;
};

/**
 * Fetch raw file text from a GitHub repository via `/contents/`, returning
 * `undefined` on 404 or when the response exceeds `maxBytes`.
 */
export async function githubRawRepoFile(
  options: GitHubRawRepoFileOptions,
): Promise<string | undefined> {
  const encodedPath = options.path
    .replace(/^\/+/u, "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const refQuery =
    options.ref !== undefined && options.ref !== ""
      ? `?ref=${encodeURIComponent(options.ref)}`
      : "";
  const response = await githubRestFetch({
    path: `${githubRepoBasePath(options.owner, options.name)}/contents/${encodedPath}${refQuery}`,
    token: options.token,
    accept: "application/vnd.github.raw+json",
    baseUrl: options.baseUrl,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: options.signal,
    fetch: options.fetch,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) {
      return undefined;
    }
    throw new UpstreamError(
      "github",
      `HTTP ${String(response.status)}`,
      response.status,
    );
  }
  return await readTextWithByteLimit(
    response,
    options.maxBytes ?? DEFAULT_RAW_FILE_MAX_BYTES,
  );
}

export type GitHubGraphqlRequestOptions = {
  readonly token: string;
  readonly query: string;
  readonly variables?: Record<string, unknown> | undefined;
  readonly baseUrl?: string | undefined;
  readonly userAgent?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly redirect?: "error" | "follow" | "manual" | undefined;
  readonly fetch?: Fetch | undefined;
};

/**
 * POST one GitHub GraphQL operation with standard headers, timeout, and Zod
 * validation of the `data` payload.
 */
export async function githubGraphql<T extends z.ZodType>(
  options: GitHubGraphqlRequestOptions,
  dataSchema: T,
): Promise<z.infer<T>> {
  const url =
    options.baseUrl === undefined
      ? GITHUB_GRAPHQL_URL
      : githubApiUrl("/graphql", options.baseUrl);
  return await postGraphql(
    options.fetch ?? fetch,
    {
      upstream: "github",
      url,
      headers: githubApiHeaders(options.token, {
        userAgent: options.userAgent,
      }),
      query: options.query,
      ...(options.variables === undefined
        ? {}
        : { variables: options.variables }),
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.redirect === undefined ? {} : { redirect: options.redirect }),
    },
    dataSchema,
  );
}
