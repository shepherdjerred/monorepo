import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { z } from "zod";
import type { TestEngineRepository } from "./repository.ts";
import {
  IngestEvalPayloadSchema,
  IngestRunPayloadSchema,
} from "./shared/ingest-schema.ts";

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

    const result = await options.handle(parsed.data);
    return context.json(result, 200);
  };
}

export function createIngestRunHandler(options: {
  readonly repository: TestEngineRepository;
  readonly ingestToken?: string | undefined;
}): (context: Context) => Promise<Response> {
  return createValidatedIngestHandler({
    ingestToken: options.ingestToken,
    schema: IngestRunPayloadSchema,
    errorMessage: "Invalid ingest payload",
    handle: (payload) => options.repository.ingestRun(payload),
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
