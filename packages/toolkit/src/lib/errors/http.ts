import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import { DEFAULT_TAILNET_CONSOLE_URL } from "@shepherdjerred/errors/contract";
import type { AppRouter } from "@shepherdjerred/errors/trpc-contract";
import { TRPCClientError } from "@trpc/client";
import { z } from "zod";
import { optionalEnv } from "#lib/config.ts";

const MAX_SERVER_PAGE_SIZE = 200;
const DEFAULT_MAX_PAGES = 100;

export type ErrorsRequestOptions = {
  readonly baseUrl?: string | undefined;
};

export function errorsBaseUrl(explicitUrl?: string): string {
  const raw =
    explicitUrl ?? optionalEnv("ERRORS_URL") ?? DEFAULT_TAILNET_CONSOLE_URL;
  const parsed = new URL(raw);
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error("ERRORS_URL must not include credentials");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("ERRORS_URL must be http or https");
  }
  const pathname = parsed.pathname
    .replace(/\/+$/u, "")
    .replace(/\/api\/v1$/u, "");
  return `${parsed.origin}${pathname}`;
}

/**
 * The typed tRPC client for the errors console (`/trpc`), sending the
 * optional `ERRORS_TOKEN` as a bearer token. Over the tailnet URL the
 * Tailscale proxy names the caller instead.
 */
export function errorsClient(options?: ErrorsRequestOptions) {
  const token = optionalEnv("ERRORS_TOKEN");
  return createConsoleClient<AppRouter>({
    url: errorsBaseUrl(options?.baseUrl),
    ...(token === undefined ? {} : { token }),
  });
}

export type ErrorsClient = ReturnType<typeof errorsClient>;

const ErrorDataSchema = z.object({ httpStatus: z.number().int() });

/**
 * Runs one call against the errors console. A refusal reads as
 * `Errors API error (<status>): <message>`; the token is never part of it.
 */
export async function errorsCall<T>(
  options: ErrorsRequestOptions | undefined,
  call: (client: ErrorsClient) => Promise<T>,
): Promise<T> {
  try {
    return await call(errorsClient(options));
  } catch (error) {
    if (error instanceof TRPCClientError) {
      const data: unknown = error.data;
      const status = ErrorDataSchema.safeParse(data).data?.httpStatus;
      throw new Error(
        `Errors API error (${status === undefined ? "network" : String(status)}): ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
}

function validatePaginationBounds(
  limit: number | undefined,
  maxPages: number | undefined,
): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    throw new Error(
      `Invalid limit: ${String(limit)}. Expected a non-negative integer.`,
    );
  }
  if (maxPages !== undefined && (!Number.isInteger(maxPages) || maxPages < 1)) {
    throw new Error(
      `Invalid maxPages: ${String(maxPages)}. Expected a positive integer.`,
    );
  }
}

function resolvePageLimit(
  limit: number | undefined,
  collectedCount: number,
): number {
  return limit === undefined
    ? MAX_SERVER_PAGE_SIZE
    : Math.min(MAX_SERVER_PAGE_SIZE, limit - collectedCount);
}

function advanceCursor(
  nextCursor: string | null,
  seenCursors: Set<string>,
): string | null {
  if (nextCursor === null || nextCursor.length === 0) {
    return null;
  }
  if (seenCursors.has(nextCursor)) {
    throw new Error(
      `Errors API pagination cycle detected at cursor ${nextCursor}`,
    );
  }
  seenCursors.add(nextCursor);
  return nextCursor;
}

export type CursorPage<T> = {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
};

/** One page request; `limit` and `cursor` are absent for a single default page. */
export type FetchCursorPage<T> = (page: {
  readonly limit?: number;
  readonly cursor?: string;
}) => Promise<CursorPage<T>>;

export type CollectCursorPagesArgs<T> = {
  readonly fetchPage: FetchCursorPage<T>;
  readonly followCursors: boolean;
  readonly limit?: number | undefined;
  readonly maxPages?: number | undefined;
};

export async function collectCursorPages<T>(
  args: CollectCursorPagesArgs<T>,
): Promise<T[]> {
  const {
    fetchPage,
    followCursors,
    limit,
    maxPages = DEFAULT_MAX_PAGES,
  } = args;
  validatePaginationBounds(limit, maxPages);
  if (limit === 0) {
    return [];
  }
  if (!followCursors && limit === undefined) {
    const page = await fetchPage({});
    return [...page.items];
  }

  const collected: T[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;

  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const page = await fetchPage({
      limit: resolvePageLimit(limit, collected.length),
      ...(cursor === null ? {} : { cursor }),
    });
    collected.push(...page.items);
    if (limit !== undefined && collected.length >= limit) {
      return collected.slice(0, limit);
    }
    cursor = advanceCursor(page.nextCursor, seenCursors);
    if (cursor === null) {
      return collected;
    }
  }

  throw new Error(
    `Errors API pagination exceeded ${String(maxPages)} pages; narrow your query or pass --limit`,
  );
}
