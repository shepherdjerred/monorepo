import type { Hono } from "hono";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { IdempotencyKeySchema } from "#infrastructure/commands.ts";
import {
  ReplaceSubtitleRequestSchema,
  type ReplaceSubtitleRequest,
  type ReplaceSubtitleResponse,
} from "#shared/subtitles/replace.ts";
import { parseInput, readJson } from "#server/validation.ts";

export type SubtitleReplacementPort = {
  replaceSubtitle: (
    actor: MediaActor,
    mediaId: string,
    input: ReplaceSubtitleRequest,
    idempotencyKey?: string,
  ) => Promise<ReplaceSubtitleResponse>;
};

export function registerSubtitleReplaceRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  service: SubtitleReplacementPort,
) {
  app.post("/api/v1/media/:id/subtitles/replace", async (c) => {
    const mediaId = parseInput(z.uuid(), c.req.param("id"));
    const input = parseInput(
      ReplaceSubtitleRequestSchema,
      await readJson(c.req.raw),
    );
    const rawKey = c.req.header("Idempotency-Key");
    const idempotencyKey =
      rawKey === undefined
        ? undefined
        : parseInput(IdempotencyKeySchema, rawKey);
    return c.json(
      await service.replaceSubtitle(
        c.get("actor"),
        mediaId,
        input,
        idempotencyKey,
      ),
      202,
    );
  });
}
