import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const worldsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.worlds.path,
  component: pageChunk("worlds", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/worlds/worlds-page.tsx");
    return page.WorldsPage;
  }),
});

export const worldRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.world.path,
  component: pageChunk("world", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/worlds/world-page.tsx");
    return page.WorldPage;
  }),
});
