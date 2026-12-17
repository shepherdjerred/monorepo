import type { Context, Hono } from "hono";
import {
  PROTECTION_DENIALS_API_PATH,
  STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH,
  WORLD_CHANGES_API_PATH,
} from "@shepherdjerred/storm-stats/shared/routes.ts";
import {
  DEFAULT_TRAVEL_WINDOW,
  TravelWindowSchema,
  type TravelWindow,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import type { StormStatsStore } from "./store.ts";

function parseTravelWindow(c: Context): TravelWindow {
  const parsed = TravelWindowSchema.safeParse(c.req.query("window"));
  return parsed.success ? parsed.data : DEFAULT_TRAVEL_WINDOW;
}

/** Aggregate-only travel and protection reads, on both read listeners. */
export function registerTravelReadRoutes(
  app: Hono,
  store: StormStatsStore,
  now: () => Date,
): void {
  app.get(WORLD_CHANGES_API_PATH, (c) =>
    c.json(store.getWorldChanges(parseTravelWindow(c), now()), 200),
  );
  app.get(PROTECTION_DENIALS_API_PATH, (c) =>
    c.json(store.getProtectionDenials(parseTravelWindow(c), now()), 200),
  );
}

/** Per-player unexpected world changes: staff listener only, never cached. */
export function registerTravelStaffRoutes(
  app: Hono,
  store: StormStatsStore,
  now: () => Date,
): void {
  app.get(STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH, (c) =>
    c.json(
      store.getStaffUnexpectedWorldChanges(parseTravelWindow(c), now()),
      200,
      { "Cache-Control": "no-store" },
    ),
  );
}
