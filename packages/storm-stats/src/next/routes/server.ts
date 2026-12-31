import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const serverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.server.path,
  component: pageChunk("server", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/server/server-page.tsx");
    return page.ServerPage;
  }),
});
