import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const townsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.towns.path,
  component: pageChunk("towns", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/towns/towns-page.tsx");
    return page.TownsPage;
  }),
});

export const townRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.town.path,
  component: pageChunk("town", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/towns/town-page.tsx");
    return page.TownPage;
  }),
});
