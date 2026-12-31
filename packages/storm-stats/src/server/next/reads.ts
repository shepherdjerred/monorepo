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
import { createAnswerCache } from "./rules/cache.ts";
import type { NextRead } from "./read.ts";

export const NEXT_READS: readonly NextRead[] = [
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
 * Successful answers are reused for a short time unless a read is `live`.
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
  const answers = createAnswerCache();
  const json = { "Content-Type": "application/json" };
  for (const { path, read, live } of reads) {
    app.get(path, async (c) => {
      // Ahead of the cache, so turning the redesign off takes effect at once.
      if (!(await deps.enabled())) return c.json({ error: "Not found" }, 404);
      const url = new URL(c.req.url);
      // The path holds the parameters. The role keeps staff answers apart.
      const key = `${deps.viewer} ${url.pathname}${url.search}`;
      const now = deps.now();
      const cached = live === true ? null : answers.get(key, now);
      if (cached !== null) return c.body(cached, 200, json);
      const result = deps.store.read((db) =>
        read({
          db,
          now,
          params: c.req.param(),
          query: url.searchParams,
          viewer: deps.viewer,
        }),
      );
      if (result.status !== 200) {
        return c.json({ error: result.error }, result.status);
      }
      const body = JSON.stringify(result.body);
      if (live !== true) answers.set(key, body, now);
      return c.body(body, 200, json);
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
