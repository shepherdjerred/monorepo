import type { Hono } from "hono";
import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { matchPath } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import type { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { adventureReads } from "./adventure.ts";
import { coverageReads } from "./coverage.ts";
import { economyReads } from "./economy.ts";
import { eventsReads } from "./events.ts";
import { gamesReads } from "./games.ts";
import { itemsReads } from "./items.ts";
import { leaderboardsReads } from "./leaderboards.ts";
import { overviewReads } from "./overview.ts";
import { perksReads } from "./perks.ts";
import { playersReads } from "./players.ts";
import { serverReads } from "./server.ts";
import { townsReads } from "./towns.ts";
import { worldsReads } from "./worlds.ts";
import type { NextRead } from "./read.ts";

const NEXT_READS: readonly NextRead[] = [
  ...coverageReads,
  ...overviewReads,
  ...eventsReads,
  ...perksReads,
  ...townsReads,
  ...economyReads,
  ...itemsReads,
  ...playersReads,
  ...leaderboardsReads,
  ...adventureReads,
  ...worldsReads,
  ...gamesReads,
  ...serverReads,
];

/**
 * Mounts the redesigned site's reads. On the public listener they don't exist
 * until the redesign is on: a request gets the same 404 as an unknown address.
 */
export function registerNextReads(
  app: Hono,
  deps: {
    readonly store: Pick<StormStatsStore, "read">;
    readonly now: () => Date;
    readonly viewer: ViewerRole;
    readonly enabled: () => Promise<boolean>;
  },
  reads: readonly NextRead[] = NEXT_READS,
): void {
  for (const { path, read } of reads) {
    app.get(path, async (c) => {
      if (!(await deps.enabled())) return c.json({ error: "Not found" }, 404);
      const result = deps.store.read((db) =>
        read({
          db,
          now: deps.now(),
          params: c.req.param(),
          query: new URL(c.req.url).searchParams,
          viewer: deps.viewer,
        }),
      );
      return result.status === 200
        ? c.json(result.body, 200)
        : c.json({ error: result.error }, result.status);
    });
  }
}

/** The metric label of a redesigned site's read, or null for another path. */
export function nextReadRoute(
  pathname: string,
  reads: readonly NextRead[] = NEXT_READS,
): string | null {
  return (
    reads.find(({ path }) => matchPath(path, pathname, ":") !== null)?.path ??
    null
  );
}
