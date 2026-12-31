import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const gamesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.games.path,
  component: pageChunk("games", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/games/games-page.tsx");
    return page.GamesPage;
  }),
});
