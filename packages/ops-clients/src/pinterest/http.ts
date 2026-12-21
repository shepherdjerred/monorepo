import type { z } from "zod";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import {
  PINTEREST_API_BASE,
  PINTEREST_SANDBOX_API_BASE,
  exchangePinterestToken,
  redactPinterestSecrets,
  type PinterestAccessToken,
  type PinterestAuthCredentials,
} from "./auth.ts";
import { createPinterestPagedResponseSchema } from "./schemas.ts";

const PINTEREST_HTTP_TIMEOUT_MS = 30_000;
const PINTEREST_PAGE_SIZE = 250;
const PINTEREST_MAX_PAGES = 50;
const PINTEREST_ANALYTICS_ID_CHUNK_SIZE = 100;
const TOKEN_REFRESH_BUFFER_MS = 60_000;

export type PinterestClientOptions = {
  readonly credentials: PinterestAuthCredentials;
  readonly sandbox?: boolean | undefined;
  readonly apiBase?: string | undefined;
  readonly fetchImpl?: Fetch | undefined;
  readonly now?: (() => Date) | undefined;
};

export type PinterestQueryMap = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

export type PinterestBatchResult<T> = {
  readonly items: readonly T[];
  readonly exceptions: readonly {
    readonly index: number;
    readonly code?: number | undefined;
    readonly message?: string | undefined;
  }[];
};

export function chunkIds(
  ids: readonly string[],
  chunkSize = PINTEREST_ANALYTICS_ID_CHUNK_SIZE,
): readonly (readonly string[])[] {
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: (readonly string[])[] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

function validateIsoDate(value: string, label: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`Invalid ${label} "${value}". Expected YYYY-MM-DD.`);
  }
}

export function resolvePinterestDateRange(input: {
  readonly since?: string | undefined;
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly now?: Date | undefined;
}): { readonly startDate: string; readonly endDate: string } {
  const now = input.now ?? new Date();
  const todayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const defaultEnd = todayUtc.toISOString().slice(0, 10);

  if (input.start !== undefined) {
    if (input.since !== undefined) {
      throw new Error("Cannot combine --since with --start.");
    }
    const endDate = input.end ?? defaultEnd;
    validateIsoDate(input.start, "--start");
    validateIsoDate(endDate, "--end");
    if (input.start > endDate) {
      throw new Error(`Start date ${input.start} is after end date ${endDate}`);
    }
    return { startDate: input.start, endDate };
  }

  const sinceRaw = input.since ?? "30d";
  const match = /^(\d+)d$/u.exec(sinceRaw);
  if (match === null) {
    throw new Error(
      `Invalid --since "${sinceRaw}". Expected <N>d (e.g. 7d, 30d, 90d).`,
    );
  }
  const days = Number.parseInt(match[1] ?? "30", 10);
  if (days < 1 || days > 90) {
    throw new Error(
      `Pinterest Analytics --since must be between 1d and 90d (got ${sinceRaw}).`,
    );
  }
  const endDate = input.end ?? defaultEnd;
  validateIsoDate(endDate, "--end");
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  const startDate = new Date(endMs - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { startDate, endDate };
}

function appendQueryParams(
  params: URLSearchParams,
  query: PinterestQueryMap,
): void {
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (typeof value === "string") {
      params.append(key, value);
    } else {
      for (const entry of value) {
        params.append(key, entry);
      }
    }
  }
}

function parseJsonOrThrow(rawText: string, context: string): unknown {
  if (rawText.trim().length === 0) return {};
  try {
    return JSON.parse(rawText);
  } catch {
    throw new Error(`${context} returned invalid JSON`);
  }
}

export function unwrapBatchResponse<T>(
  parsed: {
    readonly items: readonly {
      readonly data?: T | null | undefined;
      readonly exceptions?:
        | readonly {
            readonly code?: number | undefined;
            readonly message?: string | undefined;
          }[]
        | null
        | undefined;
    }[];
  },
  context: string,
): PinterestBatchResult<T> {
  const items: T[] = [];
  const exceptions: {
    readonly index: number;
    readonly code?: number | undefined;
    readonly message?: string | undefined;
  }[] = [];

  for (const [index, entry] of parsed.items.entries()) {
    if (entry.data !== undefined && entry.data !== null) {
      items.push(entry.data);
    }
    if (entry.exceptions !== undefined && entry.exceptions !== null) {
      for (const exception of entry.exceptions) {
        exceptions.push({
          index,
          code: exception.code,
          message: exception.message,
        });
      }
    }
  }

  if (exceptions.length > 0 && items.length === 0) {
    const summary = exceptions
      .map(
        (ex) =>
          `[${String(ex.index)}] ${ex.code === undefined ? "" : `(${String(ex.code)}) `}${ex.message ?? "Unknown error"}`,
      )
      .join("; ");
    throw new Error(`${context} rejected by Pinterest: ${summary}`);
  }
  return { items, exceptions };
}

export class PinterestHttpTransport {
  private readonly credentials: PinterestAuthCredentials;
  private readonly apiBase: string;
  private readonly fetchImpl: Fetch;
  private readonly now: () => Date;
  private cachedToken: PinterestAccessToken | undefined;
  private inflightToken: Promise<PinterestAccessToken> | undefined;

  constructor(options: PinterestClientOptions) {
    this.credentials = options.credentials;
    this.apiBase =
      options.apiBase ??
      (options.sandbox === true
        ? PINTEREST_SANDBOX_API_BASE
        : PINTEREST_API_BASE);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  private secretValues(): string[] {
    const secrets: string[] = [];
    if (this.credentials.mode === "access_token") {
      secrets.push(this.credentials.accessToken);
    } else {
      secrets.push(this.credentials.clientSecret);
      if (this.credentials.mode === "refresh_token") {
        secrets.push(this.credentials.refreshToken);
      }
    }
    if (this.cachedToken !== undefined) {
      secrets.push(this.cachedToken.accessToken);
      if (this.cachedToken.refreshToken !== undefined) {
        secrets.push(this.cachedToken.refreshToken);
      }
    }
    return secrets;
  }

  private async getAccessToken(): Promise<string> {
    if (this.credentials.mode === "access_token") {
      return this.credentials.accessToken;
    }
    const current = this.cachedToken;
    const nowMs = this.now().getTime();
    if (
      current !== undefined &&
      current.expiresAt.getTime() - nowMs > TOKEN_REFRESH_BUFFER_MS
    ) {
      return current.accessToken;
    }
    this.inflightToken ??= exchangePinterestToken(this.credentials, {
      apiBase: this.apiBase,
      fetchImpl: this.fetchImpl,
      now: this.now(),
    });
    try {
      const token = await this.inflightToken;
      this.cachedToken = token;
      return token.accessToken;
    } finally {
      this.inflightToken = undefined;
    }
  }

  async requestRaw(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    apiPath: string,
    options: {
      readonly query?: PinterestQueryMap | undefined;
      readonly body?: unknown;
    } = {},
  ): Promise<unknown> {
    if (!apiPath.startsWith("/") || apiPath.startsWith("//")) {
      throw new Error(
        `Pinterest API path must start with a single "/": got "${apiPath}"`,
      );
    }
    const token = await this.getAccessToken();
    const url = new URL(`${this.apiBase}${apiPath}`);
    if (options.query !== undefined) {
      appendQueryParams(url.searchParams, options.query);
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    };
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(PINTEREST_HTTP_TIMEOUT_MS),
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }

    const response = await this.fetchImpl(url.toString(), init);
    const rawText = await response.text();
    if (!response.ok) {
      const safeText = redactPinterestSecrets(rawText, this.secretValues());
      throw new Error(
        `Pinterest API ${method} ${apiPath} failed with HTTP ${String(response.status)}: ${safeText.slice(0, 500)}`,
      );
    }
    if (response.status === 204) {
      return {};
    }
    return parseJsonOrThrow(rawText, `Pinterest API ${method} ${apiPath}`);
  }

  async getJson<T extends z.ZodType>(
    apiPath: string,
    schema: T,
    query?: PinterestQueryMap,
  ): Promise<z.infer<T>> {
    const raw = await this.requestRaw("GET", apiPath, { query });
    return schema.parse(raw);
  }

  async fetchPaged<T extends z.ZodType>(
    apiPath: string,
    itemSchema: T,
    query: PinterestQueryMap = {},
  ): Promise<z.infer<T>[]> {
    const ResponseSchema = createPinterestPagedResponseSchema(itemSchema);
    const items: z.infer<T>[] = [];
    let bookmark: string | undefined;

    for (let page = 0; page < PINTEREST_MAX_PAGES; page += 1) {
      const parsed = await this.getJson(apiPath, ResponseSchema, {
        ...query,
        page_size: String(PINTEREST_PAGE_SIZE),
        ...(bookmark === undefined ? {} : { bookmark }),
      });
      items.push(...parsed.items);
      if (
        parsed.bookmark === null ||
        parsed.bookmark === undefined ||
        parsed.bookmark.length === 0
      ) {
        return items;
      }
      bookmark = parsed.bookmark;
    }

    throw new Error(
      `Pinterest pagination exceeded ${String(PINTEREST_MAX_PAGES)} pages for ${apiPath}`,
    );
  }
}
