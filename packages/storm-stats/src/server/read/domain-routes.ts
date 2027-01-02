import { registerMapPictureReads } from "@shepherdjerred/storm-stats/server/map-pictures/routes.ts";
import type { Hono } from "hono";
import { DuelQuerySchema } from "@shepherdjerred/storm-stats/shared/ingest/duels.ts";
import { MinigamesQuerySchema } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import {
  IsoTimestampSchema,
  type ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ServerHealthWindowSchema } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

export function registerDomainReads(
  app: Hono,
  store: StormStatsStore,
  nowFn: () => Date,
  viewer: ViewerRole,
) {
  registerMapPictureReads(app, store.mapPictures);
  app.get("/api/v1/minigames/duels", (c) => {
    const parsed = DuelQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "Invalid duel filter." }, 400);
    return c.json(store.duels.board(parsed.data), 200);
  });
  app.get("/api/v1/minigames/duels/:id/events", (c) =>
    c.json(store.duels.moments(c.req.param("id")), 200),
  );
  app.get("/api/v1/minigames", (c) => {
    const parsed = MinigamesQuerySchema.safeParse(c.req.query());
    if (!parsed.success)
      return c.json({ error: "Invalid leaderboard or match page." }, 400);
    return c.json(store.getMinigamesOverview(nowFn(), parsed.data), 200);
  });

  app.get("/api/v1/minigames/rwf/matches/:id", (c) => {
    const match = store.getRwfMatchDetail(c.req.param("id"), nowFn());
    return match === null
      ? c.json({ error: "Match not found" }, 404)
      : c.json(match, 200);
  });

  app.get("/api/v1/server-health", (c) => {
    const parsedWindow = ServerHealthWindowSchema.safeParse(
      c.req.query("window"),
    );
    const window = parsedWindow.success ? parsedWindow.data : "24h";
    return c.json(store.getServerHealth(window, nowFn(), viewer), 200);
  });

  app.get("/api/v1/server-health/sample", (c) => {
    const at = IsoTimestampSchema.safeParse(c.req.query("at"));
    if (!at.success)
      return c.json({ error: "A valid sample time is required." }, 400);
    const result = store.getServerHealthSample(at.data, viewer);
    return result === null
      ? c.json({ error: "This server sample is unavailable." }, 404)
      : c.json(result, 200);
  });
}
