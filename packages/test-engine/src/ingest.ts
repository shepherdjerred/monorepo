import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import type { TestEngineRepository } from "./repository.ts";
import {
  IngestEvalPayloadSchema,
  IngestRunPayloadSchema,
} from "./shared/ingest-schema.ts";

export const DEFAULT_MAX_CONCURRENT_INGESTS = 4;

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

function createValidatedIngestHandler<TSchema extends z.ZodType>(options: {
  readonly ingestToken?: string | undefined;
  readonly schema: TSchema;
  readonly errorMessage: string;
  readonly handle: (payload: z.infer<TSchema>) => Promise<unknown>;
}): (context: Context) => Promise<Response> {
  return async (context: Context): Promise<Response> => {
    const expectedToken = options.ingestToken;
    if (expectedToken !== undefined && expectedToken.length > 0) {
      const provided = extractBearerToken(context.req.header("authorization"));
      if (provided === null || !tokensMatch(expectedToken, provided)) {
        return context.json({ error: "Unauthorized" }, 401);
      }
    }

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
  readonly ingestToken?: string | undefined;
  readonly maxConcurrentIngests?: number | undefined;
}): (context: Context) => Promise<Response> {
  const limitIngest = createConcurrencyLimiter(
    options.maxConcurrentIngests ?? DEFAULT_MAX_CONCURRENT_INGESTS,
  );
  return createValidatedIngestHandler({
    ingestToken: options.ingestToken,
    schema: IngestRunPayloadSchema,
    errorMessage: "Invalid ingest payload",
    handle: (payload) =>
      limitIngest(() => options.repository.ingestRun(payload)),
  });
}

export function createIngestEvalHandler(options: {
  readonly repository: TestEngineRepository;
  readonly ingestToken?: string | undefined;
}): (context: Context) => Promise<Response> {
  return createValidatedIngestHandler({
    ingestToken: options.ingestToken,
    schema: IngestEvalPayloadSchema,
    errorMessage: "Invalid eval ingest payload",
    handle: (payload) => options.repository.ingestEval(payload),
  });
}
