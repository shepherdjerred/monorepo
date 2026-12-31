import { createRoute } from "@tanstack/react-router";
import { z } from "zod";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const playersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.players.path,
  component: pageChunk("players", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/players/players-page.tsx");
    return page.PlayersPage;
  }),
});

export const playerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.player.path,
  validateSearch: z.looseObject({ tab: z.string().optional() }),
  component: pageChunk("player", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/players/player-page.tsx");
    return page.PlayerPage;
  }),
});
