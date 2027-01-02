/** The staff pages. The server answers 404 for them on the public listener. */
import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const staffNetworkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.staffNetwork.path,
  component: pageChunk("staff-network", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/staff/network-page.tsx");
    return page.NetworkPage;
  }),
});

export const staffBouncesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.staffBounces.path,
  component: pageChunk("staff-bounces", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/staff/bounces-page.tsx");
    return page.BouncesPage;
  }),
});

export const staffQueryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.staffQuery.path,
  component: pageChunk("staff-query", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/staff/query-page.tsx");
    return page.QueryPage;
  }),
});
