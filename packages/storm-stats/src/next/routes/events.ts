import { createRoute } from "@tanstack/react-router";
import { NEXT_PAGES } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { pageChunk } from "./page-chunk.tsx";
import { rootRoute } from "./root.ts";

export const eventsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.events.path,
  component: pageChunk("events", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/events/events-page.tsx");
    return page.EventsPage;
  }),
});

export const eventRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NEXT_PAGES.event.path,
  component: pageChunk("event", async () => {
    const page =
      await import("@shepherdjerred/storm-stats/next/events/event-page.tsx");
    return page.EventPage;
  }),
});
