import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.overview.path,
  component: pageChunk("overview", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/overview/overview-page.tsx");
    return page.OverviewPage;
  }),
});
