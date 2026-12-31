import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const leaderboardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.leaderboards.path,
  component: pageChunk("leaderboards", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/leaderboards/leaderboards-page.tsx");
    return page.LeaderboardsPage;
  }),
});
