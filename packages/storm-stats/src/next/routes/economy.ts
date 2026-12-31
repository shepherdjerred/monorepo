import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const economyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.economy.path,
  component: pageChunk("economy", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/economy/economy-page.tsx");
    return page.EconomyPage;
  }),
});
