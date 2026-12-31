import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const adventureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.adventure.path,
  component: pageChunk("adventure", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/adventure/adventure-page.tsx");
    return page.AdventurePage;
  }),
});
