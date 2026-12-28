import type { Hono } from "hono";
import { PlayerUuidSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { PlayerHistoryFiltersSchema } from "@shepherdjerred/storm-stats/shared/player-history.ts";
import type { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

export function registerPlayerHistory(
  app: Hono,
  store: Pick<StormStatsStore, "getPlayerHistory">,
  now: () => Date,
): void {
  app.get("/api/v1/players/:id/history", (c) => {
    if (Object.values(c.req.queries()).some((values) => values.length > 1)) {
      return c.json({ error: "Use each session filter only once." }, 400);
    }
    const filters = PlayerHistoryFiltersSchema.safeParse(c.req.query());
    if (!filters.success) {
      return c.json({ error: "Invalid session filters or date range." }, 400);
    }
    const history = store.getPlayerHistory(
      c.req.param("id"),
      filters.data,
      now(),
    );
    return history === null
      ? c.json({ error: "Player not found" }, 404)
      : c.json(history, 200);
  });
}

/** Mount only on the internal listener restricted to the forum by network policy. */
export function registerOwnerReads(
  app: Hono,
  store: Pick<StormStatsStore, "getOwnerSocial" | "getOwnerConnection">,
  now: () => Date,
): void {
  app.get("/api/owner/:resource{social|connection}/:uuid", (c) => {
    c.header("Cache-Control", "private, no-store");
    const uuid = PlayerUuidSchema.safeParse(c.req.param("uuid"));
    if (
      !uuid.success ||
      c.req.header("Origin") !== undefined ||
      Object.keys(c.req.query()).length > 0
    ) {
      return c.json({ error: "Invalid request" }, 400);
    }
    if (c.req.param("resource") === "connection") {
      return c.json(store.getOwnerConnection(uuid.data, now()), 200);
    }
    const social = store.getOwnerSocial(uuid.data, now());
    return social === null
      ? c.json({ error: "Friend data unavailable" }, 503)
      : c.json(social, 200);
  });
}
