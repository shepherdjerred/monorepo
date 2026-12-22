import type { Hono } from "hono";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import { parseInput, readJson } from "#server/validation.ts";
import {
  PlaybackTimelineQuerySchema,
  type PlaybackTimelineSchema,
} from "#shared/household/playback.ts";
import {
  WatchedCatalogQuerySchema,
  WatchHistoryImportRequestSchema,
  type HistoryAggregateStats,
  type WatchedCatalogQuery,
  type WatchedCatalogResponse,
  type WatchHistoryImportRequest,
  type WatchHistoryImportResult,
} from "#shared/watch-history/contract.ts";
import type { z } from "zod";

export type WatchHistoryRoutesService = {
  listWatched: (
    actor: MediaActor,
    query: WatchedCatalogQuery,
  ) => Promise<WatchedCatalogResponse>;
  importHistory: (
    actor: MediaActor,
    input: WatchHistoryImportRequest,
  ) => Promise<WatchHistoryImportResult>;
  history: (
    actor: MediaActor,
    query: z.infer<typeof PlaybackTimelineQuerySchema>,
  ) => Promise<
    z.infer<typeof PlaybackTimelineSchema> & { stats: HistoryAggregateStats }
  >;
  activateCollector?: (
    actor: MediaActor,
  ) => Promise<{ collectionStartedAt: string; version: number }>;
};

export function registerWatchHistoryRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  service: WatchHistoryRoutesService,
) {
  app.get("/api/v1/watched", async (c) =>
    c.json(
      await service.listWatched(
        c.get("actor"),
        parseInput(WatchedCatalogQuerySchema, c.req.query()),
      ),
    ),
  );

  app.get("/api/v1/history", async (c) => {
    const raw = { ...c.req.query(), view: "timeline" as const };
    return c.json(
      await service.history(
        c.get("actor"),
        parseInput(PlaybackTimelineQuerySchema, raw),
      ),
    );
  });

  app.post("/api/v1/manage/watch-history/import", async (c) => {
    const actor = c.get("actor");
    requireOwner(actor);
    return c.json(
      await service.importHistory(
        actor,
        parseInput(WatchHistoryImportRequestSchema, await readJson(c.req.raw)),
      ),
    );
  });

  if (service.activateCollector !== undefined) {
    const activate = service.activateCollector;
    app.post("/api/v1/manage/watch-history/activate-collector", async (c) => {
      const actor = c.get("actor");
      requireOwner(actor);
      return c.json(await activate(actor));
    });
  }
}
