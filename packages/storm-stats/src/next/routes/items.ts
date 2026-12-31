import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const itemsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.items.path,
  component: pageChunk("items", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/items/items-page.tsx");
    return page.ItemsPage;
  }),
});

export const itemRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.item.path,
  component: pageChunk("item", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/items/item-page.tsx");
    return page.ItemPage;
  }),
});
