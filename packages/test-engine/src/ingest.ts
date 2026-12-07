import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { TestEngineRepository } from "./repository.ts";
import { IngestRunPayloadSchema } from "./shared/ingest-schema.ts";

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

export function createIngestRunHandler(options: {
  readonly repository: TestEngineRepository;
  readonly ingestToken?: string | undefined;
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

    const parsed = IngestRunPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return context.json(
        {
          error: "Invalid ingest payload",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }

    const result = await options.repository.ingestRun(parsed.data);
    return context.json(result, 200);
  };
}
