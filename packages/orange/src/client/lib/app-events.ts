import { hashKey, type QueryClient } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { PRESET_CATEGORIES } from "@shepherdjerred/orange/shared/preset-categories.ts";
import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import type {
  ChronoFilter,
  CommentNode,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import type { AppRouter } from "@shepherdjerred/orange/shared/trpc-contract.ts";
import type { HnRouter } from "@shepherdjerred/orange/client/router.tsx";
import { trackOrangeEvent } from "./analytics.ts";
import { readLocalFilters, writeLocalFilters } from "./filters.ts";
import {
  applyAppearance,
  pickAppearance,
  startAppearanceSync,
} from "./appearance.ts";
import type { HnTrpcClient } from "./trpc.ts";

export type HnServices = {
  readonly queryClient: QueryClient;
  readonly trpcClient: HnTrpcClient;
  readonly router: HnRouter;
};

function maxCommentId(comments: readonly CommentNode[]): number {
  return comments.reduce(
    (max, node) => Math.max(max, node.id, maxCommentId(node.children)),
    0,
  );
}

function recordFeed(feed: string, page: number): void {
  trackOrangeEvent("orange:feed_viewed", { feed, page });
}

const FEED_ROUTES = [
  "/top",
  "/new",
  "/best",
  "/ask",
  "/show",
  "/jobs",
] as const;

/**
 * App-wide reactions to navigation, the signed-in viewer and other tabs. They
 * belong to those events rather than to a mounted component, so they are
 * installed once at startup.
 */
export function startAppEvents(services: HnServices): () => void {
  const { queryClient, trpcClient, router } = services;
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });

  const stopAppearanceSync = startAppearanceSync();

  // Filters chosen while signed out move into the account at sign-in.
  const moveLocalFiltersToAccount = async () => {
    const local = readLocalFilters();
    const prefs = PRESET_CATEGORIES.flatMap(({ id }) => {
      const pref = local[id];
      return pref === undefined ? [] : [{ ruleId: id, ...pref }];
    });
    if (prefs.length === 0) return;
    try {
      await trpcClient.categories.setPrefs.mutate({ prefs });
    } catch {
      // They stay in this browser and move the next time the viewer loads.
      return;
    }
    writeLocalFilters({});
    await queryClient.invalidateQueries({
      queryKey: trpc.categories.pathKey(),
    });
  };

  const viewerKey = trpc.auth.me.queryKey();
  const viewerHash = hashKey(viewerKey);
  let accountId: string | undefined;
  let accountAppearance: string | undefined;
  const stopViewer = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (event.query.queryHash !== viewerHash) return;
    const viewer = queryClient.getQueryData(viewerKey);
    const preferences = viewer?.account?.preferences;
    const saving = queryClient.isMutating({
      mutationKey: trpc.library.updatePreferences.mutationKey(),
    });
    // While a choice is being saved, the account still holds the old one.
    if (preferences !== undefined && saving === 0) {
      const appearance = pickAppearance(preferences);
      const key = JSON.stringify(appearance);
      if (key !== accountAppearance) {
        accountAppearance = key;
        applyAppearance(appearance);
      }
    }
    const id = viewer?.account?.id;
    if (id !== accountId) {
      accountId = id;
      if (id !== undefined) void moveLocalFiltersToAccount();
    }
  });

  const loadViewer = (): Promise<ViewerState> =>
    queryClient.query(
      trpc.auth.me.queryOptions(undefined, { staleTime: 30_000 }),
    );

  // Marks the story read only after its detail has loaded, so comments that are
  // new since the last visit stay highlighted for this reading.
  const recordStoryVisit = async (id: number, isCurrent: () => boolean) => {
    const viewer = await loadViewer();
    if (!viewer.authenticated) return;
    const detail = await queryClient.query(
      trpc.items.detail.queryOptions({ id }),
    );
    if (detail === null || !isCurrent()) return;
    await trpcClient.items.markVisited.mutate({
      id: detail.id,
      commentCount: detail.descendants,
      maxSeenCommentId: maxCommentId(detail.comments),
    });
  };

  const recordChrono = async (filter: ChronoFilter | undefined) => {
    if (filter !== undefined) {
      trackOrangeEvent("orange:chrono_viewed", { filter });
      return;
    }
    const viewer = await loadViewer();
    const { chronoFilter } =
      viewer.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;
    trackOrangeEvent("orange:chrono_viewed", { filter: chronoFilter });
  };

  const recordHome = async () => {
    const viewer = await loadViewer();
    if (viewer.account?.preferences.defaultHome === "chrono") {
      await recordChrono(undefined);
    } else {
      recordFeed("top", 1);
    }
  };

  const recordFolder = async (slug: string) => {
    const viewer = await loadViewer();
    if (!viewer.authenticated) return;
    const feed = await queryClient.query(
      trpc.categories.folderFeed.queryOptions({ slug }),
    );
    if (feed === null) return;
    trackOrangeEvent("orange:folder_viewed", { sort: feed.folder.sortMode });
  };

  const recordView = async (isCurrent: () => boolean) => {
    const match = router.state.matches.at(-1);
    if (match === undefined) return;
    const feed = FEED_ROUTES.find((route) => route === match.routeId);
    if (feed !== undefined && "page" in match.search) {
      recordFeed(feed.slice(1), match.search.page);
      return;
    }
    if (match.routeId === "/") await recordHome();
    if (match.routeId === "/chrono") await recordChrono(match.search.filter);
    if (match.routeId === "/folder/$slug")
      await recordFolder(match.params.slug);
    if (match.routeId === "/item/$id") {
      const id = Number(match.params.id);
      if (Number.isInteger(id) && id > 0) await recordStoryVisit(id, isCurrent);
    }
  };

  let currentView: string | undefined;
  const recordCurrentView = async (view: string) => {
    try {
      await recordView(() => currentView === view);
    } catch {
      // The page itself shows a failed load; recording a view is best effort.
    }
  };
  const stopRouter = router.subscribe("onResolved", ({ toLocation }) => {
    // Hash changes and refreshes of the same address are not new views.
    const view = `${toLocation.pathname}${toLocation.searchStr}`;
    if (view === currentView) return;
    currentView = view;
    void recordCurrentView(view);
  });

  return () => {
    stopAppearanceSync();
    stopViewer();
    stopRouter();
  };
}
