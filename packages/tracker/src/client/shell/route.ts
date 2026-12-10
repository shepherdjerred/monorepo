import { z } from "zod";
import { rootRouteId, useMatches, useParams } from "@tanstack/react-router";

const ViewSchema = z.enum([
  "home",
  "issues",
  "board",
  "forum",
  "forum-thread",
  "project",
  "issue",
  "projects",
  "actors",
  "actor",
  "activity",
  "settings",
  "not-found",
]);
export type View = z.infer<typeof ViewSchema>;
const StaticDataSchema = z.object({ view: ViewSchema });

/** Every route declares its view as static data; router.tsx builds it here. */
export function viewData(view: View) {
  return { view };
}

const LeafSchema = z.object({ routeId: z.string(), staticData: z.unknown() });

const RouteParamsSchema = z.object({
  identifier: z.string().optional(),
  slug: z.string().optional(),
  key: z.string().optional(),
});

/** The matched leaf route, as the persistent layout needs to know it. */
export function useRoute() {
  const leaf = LeafSchema.parse(
    useMatches({ select: (matches: readonly unknown[]) => matches.at(-1) }),
  );
  // An address no route matches leaves only the root, which draws "not found".
  const view =
    leaf.routeId === rootRouteId
      ? "not-found"
      : StaticDataSchema.parse(leaf.staticData).view;
  const params = RouteParamsSchema.parse(useParams({ strict: false }));
  return {
    view,
    isList: view === "issues" || view === "board" || view === "project",
    identifier: view === "issue" ? params.identifier : undefined,
    forumIdentifier: view === "forum-thread" ? params.identifier : undefined,
    projectSlug: view === "project" ? params.slug : undefined,
    actorKey: view === "actor" ? params.key : undefined,
  };
}
export type RouteInfo = ReturnType<typeof useRoute>;

const HistoryStateSchema = z.object({
  __TSR_index: z.number().int().positive(),
});
/** True when an earlier entry of this tab's history belongs to the app. */
export function hasAppHistory() {
  return HistoryStateSchema.safeParse(globalThis.history.state).success;
}

/** False for clicks the browser should keep, such as "open in new tab". */
export function isPlainClick(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}) {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}
