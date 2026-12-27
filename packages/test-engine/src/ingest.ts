import { timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import type { TestEngineRepository } from "./repository.ts";
import type { FinishedUpload } from "./summaries/upload-watch.ts";
import {
  IngestEvalPayloadSchema,
  IngestRunPayloadSchema,
} from "./shared/ingest-schema.ts";

export const DEFAULT_MAX_CONCURRENT_INGESTS = 4;

/**
 * Largest ingest body accepted; anything bigger is answered 413.
 *
 * CI uploads are best effort, so a limit that is too low silently drops
 * results. The largest payload among 3,504 stored runs (December 2026) was
 * 14.7 MiB: a full-workspace run of 53,213 cases at about 288 bytes each. The
 * uploader stops at 100,000 cases, about 27.5 MiB at that size. Measure again
 * before lowering this.
 */
export const MAX_INGEST_BODY_BYTES = 64 * 1024 * 1024;

const TRANSIENT_PRISMA_CODES = new Set(["P2024", "P2028"]);

function getTransientPrismaErrorCode(error: unknown): string | null {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    TRANSIENT_PRISMA_CODES.has(error.code)
  ) {
    return error.code;
  }
  return null;
}

function createConcurrencyLimiter(maxConcurrent: number) {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  const queue: (() => void)[] = [];

  const acquire = (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      queue.push(resolve);
    });
  };

  const release = (): void => {
    const next = queue.shift();
    if (next !== undefined) {
      // Transfer the active slot directly to the queued waiter so no
      // concurrent arrival can jump the queue or exceed `limit`.
      next();
      return;
    }
    active -= 1;
  };

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  };
}

function tokensMatch(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(actual, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function extractBearerToken(headerValue: string | undefined): string | null {
  if (headerValue === undefined) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

/**
 * Guards for every ingest route: the bearer token first, so an unauthorized
 * caller's body is never read, then the body limit. Only the in-memory fixture
 * server and tests leave `ingestToken` undefined; the real server's bootstrap
 * requires one.
 */
export function createIngestGuards(
  ingestToken: string | undefined,
): readonly [MiddlewareHandler, MiddlewareHandler] {
  return [
    async (context, next) => {
      if (ingestToken !== undefined) {
        const provided = extractBearerToken(
          context.req.header("authorization"),
        );
        if (provided === null || !tokensMatch(ingestToken, provided)) {
          return context.json({ error: "Unauthorized" }, 401);
        }
      }
      return next();
    },
    bodyLimit({
      maxSize: MAX_INGEST_BODY_BYTES,
      onError: (context) =>
        context.json(
          {
            error: `Ingest payload exceeds the ${String(MAX_INGEST_BODY_BYTES)}-byte limit`,
            maxBytes: MAX_INGEST_BODY_BYTES,
          },
          413,
        ),
    }),
  ];
}

function createValidatedIngestHandler<TSchema extends z.ZodType>(options: {
  readonly schema: TSchema;
  readonly errorMessage: string;
  readonly handle: (payload: z.infer<TSchema>) => Promise<unknown>;
}): (context: Context) => Promise<Response> {
  return async (context: Context): Promise<Response> => {
    let rawBody: unknown;
    try {
      rawBody = await context.req.json();
    } catch {
      return context.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = options.schema.safeParse(rawBody);
    if (!parsed.success) {
      return context.json(
        {
          error: options.errorMessage,
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }

    try {
      const result = await options.handle(parsed.data);
      return context.json(result, 200);
    } catch (error) {
      const transientCode = getTransientPrismaErrorCode(error);
      if (transientCode !== null) {
        console.warn(
          JSON.stringify({
            message: "test_engine_ingest_transient_db_error",
            code: transientCode,
          }),
        );
        return context.json(
          {
            error: "Database temporarily busy; retry shortly",
            code: transientCode,
          },
          503,
          { "Retry-After": "2" },
        );
      }
      throw error;
    }
  };
}

export function createIngestRunHandler(options: {
  readonly repository: TestEngineRepository;
  readonly maxConcurrentIngests?: number | undefined;
  /** Called after each upload is stored or fails, with its time in the queue. */
  readonly onFinished?: (upload: FinishedUpload) => void;
}): (context: Context) => Promise<Response> {
  const limitIngest = createConcurrencyLimiter(
    options.maxConcurrentIngests ?? DEFAULT_MAX_CONCURRENT_INGESTS,
  );
  return createValidatedIngestHandler({
    schema: IngestRunPayloadSchema,
    errorMessage: "Invalid ingest payload",
    handle: async (payload) => {
      const startedAt = performance.now();
      let failed = true;
      try {
        const result = await limitIngest(() =>
          options.repository.ingestRun(payload),
        );
        failed = false;
        return result;
      } finally {
        options.onFinished?.({
          results: payload.testCases.length,
          durationMs: performance.now() - startedAt,
          failed,
        });
      }
    },
  });
}

export function createIngestEvalHandler(options: {
  readonly repository: TestEngineRepository;
}): (context: Context) => Promise<Response> {
  return createValidatedIngestHandler({
    schema: IngestEvalPayloadSchema,
    errorMessage: "Invalid eval ingest payload",
    handle: (payload) => options.repository.ingestEval(payload),
  });
}
