import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const perksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.perks.path,
  component: pageChunk("perks", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/perks/perks-page.tsx");
    return page.PerksPage;
  }),
});

export const perkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.perk.path,
  component: pageChunk("perk", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/perks/perk-page.tsx");
    return page.PerkPage;
  }),
});
