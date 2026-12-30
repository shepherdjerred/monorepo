import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  CreateUserFeedBodySchema,
  EntryViewSchema,
  MarkAllReadBodySchema,
  RetentionRunInputSchema,
  UpdateEntriesStateBodySchema,
  UpdateUserFeedBodySchema,
  type RetentionRunInput,
} from "@shepherdjerred/feeds/shared/contract.ts";
import type { FeedsService } from "./service.ts";
import type { StoreMutationFailure } from "./types.ts";

const EntriesQueryParamsSchema = z.strictObject({
  view: EntryViewSchema.default("unread"),
  category: z.string().min(1).optional(),
  feedId: z.coerce.number().int().positive().optional(),
  q: z.string().optional(),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const FeedIdParamSchema = z.coerce.number().int().positive();

async function parseJsonPayload(request: Request): Promise<unknown> {
  const rawBody = await request.text();
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    throw new HTTPException(400, { message: "request body is not JSON" });
  }
}

function parseOrBadRequest<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new HTTPException(400, { message: "invalid request" });
  }
  return parsed.data;
}

function mutationFailureResponse(
  c: Context<ConsoleEnv>,
  failure: StoreMutationFailure,
): Response {
  switch (failure.kind) {
    case "forbidden":
      return c.json({ error: failure.message }, 403);
    case "not-found":
      return c.json({ error: failure.message }, 404);
    case "conflict":
      return c.json({ error: failure.message }, 409);
    case "invalid":
      return c.json({ error: failure.message }, 400);
  }
}

export async function parseRetentionRequest(
  request: Request,
): Promise<RetentionRunInput> {
  const rawText = await request.text();
  const rawBody = rawText.trim();
  if (rawBody.length === 0) {
    return RetentionRunInputSchema.parse({});
  }
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody) as unknown;
  } catch {
    throw new HTTPException(400, { message: "request body is not JSON" });
  }
  return parseOrBadRequest(RetentionRunInputSchema, payload);
}

/**
 * Compatibility REST routes (`/api/v1/*`). The browser uses `/trpc`; these stay
 * beside tRPC calling the same `FeedsService` handlers until their request
 * count in `feeds_http_request_duration_seconds_count` drops to zero.
 */
export function registerConsoleV1Routes(
  app: Hono<ConsoleEnv>,
  service: FeedsService,
): void {
  app.get("/api/v1/summary", async (c) => c.json(await service.summary()));

  app.get("/api/v1/entries", async (c) => {
    const raw = Object.fromEntries(new URL(c.req.url).searchParams.entries());
    const parsed = parseOrBadRequest(EntriesQueryParamsSchema, raw);
    return c.json(await service.entries(parsed));
  });

  app.post("/api/v1/entries/state", async (c) => {
    const body = parseOrBadRequest(
      UpdateEntriesStateBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    return c.json(await service.updateEntriesState(body));
  });

  app.post("/api/v1/entries/mark-all-read", async (c) => {
    const body = parseOrBadRequest(
      MarkAllReadBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    return c.json(await service.markAllRead(body));
  });

  app.post("/api/v1/refresh", async (c) =>
    c.json(await service.refreshConsole()),
  );

  app.post("/api/v1/admin/retention", async (c) => {
    const body = await parseRetentionRequest(c.req.raw);
    return c.json(await service.runRetention(body));
  });

  app.get("/api/v1/feeds", async (c) => c.json(await service.listFeeds()));

  app.post("/api/v1/feeds", async (c) => {
    const body = parseOrBadRequest(
      CreateUserFeedBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    const created = await service.createUserFeed(body);
    return created.ok
      ? c.json(created.data, 201)
      : mutationFailureResponse(c, created);
  });

  app.patch("/api/v1/feeds/:id", async (c) => {
    const id = parseOrBadRequest(FeedIdParamSchema, c.req.param("id"));
    const body = parseOrBadRequest(
      UpdateUserFeedBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    const updated = await service.updateUserFeed(id, body);
    return updated.ok
      ? c.json(updated.data)
      : mutationFailureResponse(c, updated);
  });

  app.delete("/api/v1/feeds/:id", async (c) => {
    const id = parseOrBadRequest(FeedIdParamSchema, c.req.param("id"));
    const deleted = await service.deleteUserFeed(id);
    return deleted.ok
      ? c.json(deleted.data)
      : mutationFailureResponse(c, deleted);
  });
}
