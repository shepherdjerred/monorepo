import { useRef, useState, type ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import {
  RouterLink,
  trpcErrorMessage,
  useHubHiddenConsoles,
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import {
  Banner,
  Button,
  FigureStrip,
  State,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import type {
  EntryListItem,
  FeedHealthItem,
  SummaryResponse,
} from "@shepherdjerred/feeds/shared/contract.ts";
import {
  useCreateUserFeed,
  useDeleteUserFeed,
  useEntries,
  useFeedsList,
  useMarkAllRead,
  useRefreshFeeds,
  useSummary,
  useUpdateEntriesState,
  useUpdateUserFeed,
} from "./api.ts";
import { EntriesSection } from "./entry-table.tsx";
import { DeleteFeedDialog, FeedsSection } from "./feeds-table.tsx";
import {
  buildMarkAllReadBody,
  buildSummaryFigures,
  routeTitle,
  type EntriesRoute,
  type Route,
} from "./model.ts";
import { categorySearch, entriesSearch } from "./search.ts";
import { useWorkspaceShortcuts } from "./shortcuts.ts";
import { FeedsHeader, FeedsShell } from "./sidebar.tsx";
import {
  UserFeedDialog,
  type UserFeedDialogState,
} from "./user-feed-dialog.tsx";

const noop = (): void => {
  // Unused action slot for routes without that control.
};

function SummaryStatusAndFigures({
  summary,
  summaryData,
  bannerError,
}: {
  readonly summary: Loaded<SummaryResponse>;
  readonly summaryData: SummaryResponse | undefined;
  readonly bannerError: string | undefined;
}): React.JSX.Element {
  const figures = buildSummaryFigures(summaryData);
  return (
    <>
      {summary.status === "error" ? (
        <Banner severity="error" role="alert">
          {Loaded.messageOf(summary.errors[0].error)}
        </Banner>
      ) : null}
      {summary.status === "degraded" ? (
        <Banner severity="warning" role="status">
          Showing the last known summary. Refresh failed.{" "}
          {Loaded.messageOf(summary.errors[0].error)}
        </Banner>
      ) : null}
      {figures === undefined ? null : <FigureStrip figures={figures} />}
      {bannerError === undefined ? null : (
        <Banner severity="error" role="alert">
          {bannerError}
        </Banner>
      )}
    </>
  );
}

export function FeedsLayout({
  theme,
  route,
  children,
}: {
  readonly theme: ThemeStore;
  readonly route: Route | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  useHubHiddenConsoles();
  const summary = Loaded.fromQuery(useSummary());
  const summaryData = Loaded.getOrElse(summary, undefined);
  return (
    <FeedsShell summary={summaryData} route={route} theme={theme}>
      {children}
    </FeedsShell>
  );
}

export function EntriesPage({
  route,
}: {
  readonly route: EntriesRoute;
}): React.JSX.Element {
  const pathname = useLocation({ select: (location) => location.pathname });
  const search = useRouteSearch(
    route.category === undefined ? entriesSearch : categorySearch,
  );
  const updateSearch = useSearchUpdate();
  const query = search.q ?? "";
  const [activeIndex, setActiveIndex] = useState<number | undefined>(undefined);
  const [bannerError, setBannerError] = useState<string | undefined>(undefined);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const summary = Loaded.fromQuery(useSummary());
  const summaryData = Loaded.getOrElse(summary, undefined);
  const feedsQuery = useFeedsList(route.feedId !== undefined);
  const entriesQuery = useEntries({
    view: route.view,
    category: route.category,
    feedId: route.feedId,
    q: query,
  });

  const updateStateMutation = useUpdateEntriesState();
  const markAllReadMutation = useMarkAllRead();
  const refreshMutation = useRefreshFeeds();

  const entries = entriesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const reportError = (error: unknown): void => {
    setBannerError(trpcErrorMessage(error, "Request failed."));
  };

  function updateQuery(next: string): void {
    setActiveIndex(undefined);
    updateSearch({ q: next.length > 0 ? next : undefined }, { replace: true });
  }

  function toggleRead(entry: EntryListItem): void {
    setBannerError(undefined);
    updateStateMutation.mutate(
      { ids: [entry.id], isRead: !entry.isRead },
      { onError: reportError },
    );
  }

  function toggleStar(entry: EntryListItem): void {
    setBannerError(undefined);
    updateStateMutation.mutate(
      { ids: [entry.id], isStarred: !entry.isStarred },
      { onError: reportError },
    );
  }

  function triggerRefresh(): void {
    if (refreshMutation.isPending) return;
    setBannerError(undefined);
    refreshMutation.mutate(undefined, { onError: reportError });
  }

  function triggerMarkViewRead(): void {
    const topEntry = entries[0];
    if (topEntry === undefined || markAllReadMutation.isPending) {
      return;
    }
    setBannerError(undefined);
    markAllReadMutation.mutate(
      buildMarkAllReadBody(route, query, topEntry.id),
      { onError: reportError },
    );
  }

  const bindShortcuts = useWorkspaceShortcuts({
    isEntriesRoute: true,
    entries,
    activeIndex,
    setActiveIndex,
    searchInputRef,
    onToggleRead: toggleRead,
    onToggleStar: toggleStar,
    onRefresh: triggerRefresh,
  });

  const title = routeTitle(route, feedsQuery.data?.feeds);
  const data = Loaded.map(Loaded.fromQuery(entriesQuery), ({ pages }) => ({
    entries: pages.flatMap((page) => page.items),
    nextCursor: pages.at(-1)?.nextCursor ?? null,
    totalMatching: pages[0]?.totalMatching ?? 0,
  }));

  return (
    <main id="main" className="fd-workspace" ref={bindShortcuts}>
      <FeedsHeader
        title={title}
        route={route}
        summary={summaryData}
        hasEntries={entries.length > 0}
        isRefreshing={refreshMutation.isPending}
        isMarkingRead={markAllReadMutation.isPending}
        onSelectCategoryView={(nextView) => {
          setActiveIndex(undefined);
          updateSearch({ view: nextView === "all" ? "all" : undefined });
        }}
        onRefresh={triggerRefresh}
        onMarkViewRead={triggerMarkViewRead}
        onAddFeed={noop}
      />
      <SummaryStatusAndFigures
        summary={summary}
        summaryData={summaryData}
        bannerError={bannerError}
      />
      <EntriesSection
        route={route}
        title={title}
        pathname={pathname}
        query={query}
        searchInputRef={searchInputRef}
        data={data}
        onRetry={() => {
          void entriesQuery.refetch();
        }}
        isFetchingNextPage={entriesQuery.isFetchingNextPage}
        activeIndex={activeIndex}
        onQueryChange={updateQuery}
        onSelectIndex={setActiveIndex}
        onToggleRead={toggleRead}
        onToggleStar={toggleStar}
        onLoadMore={() => {
          void entriesQuery.fetchNextPage();
        }}
      />
    </main>
  );
}

export function FeedsPage(): React.JSX.Element {
  const [dialogState, setDialogState] = useState<UserFeedDialogState>({
    kind: "closed",
  });
  const [confirmDelete, setConfirmDelete] = useState<
    FeedHealthItem | undefined
  >(undefined);
  const [bannerError, setBannerError] = useState<string | undefined>(undefined);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const route: Route = { kind: "feeds" };
  const summary = Loaded.fromQuery(useSummary());
  const summaryData = Loaded.getOrElse(summary, undefined);
  const feedsQuery = useFeedsList(true);

  const refreshMutation = useRefreshFeeds();
  const createFeedMutation = useCreateUserFeed();
  const updateFeedMutation = useUpdateUserFeed();
  const deleteFeedMutation = useDeleteUserFeed();

  const reportError = (error: unknown): void => {
    setBannerError(trpcErrorMessage(error, "Request failed."));
  };

  function triggerRefresh(): void {
    if (refreshMutation.isPending) return;
    setBannerError(undefined);
    refreshMutation.mutate(undefined, { onError: reportError });
  }

  const bindShortcuts = useWorkspaceShortcuts({
    isEntriesRoute: false,
    entries: [],
    activeIndex: undefined,
    setActiveIndex: noop,
    searchInputRef,
    onToggleRead: noop,
    onToggleStar: noop,
    onRefresh: triggerRefresh,
  });

  async function confirmDeleteFeed(): Promise<void> {
    if (confirmDelete === undefined || deleteFeedMutation.isPending) return;
    try {
      await deleteFeedMutation.mutateAsync({ id: confirmDelete.id });
      setConfirmDelete(undefined);
    } catch (error: unknown) {
      setBannerError(trpcErrorMessage(error, "Delete failed."));
      setConfirmDelete(undefined);
    }
  }

  const title = routeTitle(route, feedsQuery.data?.feeds);

  return (
    <main id="main" className="fd-workspace" ref={bindShortcuts}>
      <FeedsHeader
        title={title}
        route={route}
        summary={summaryData}
        hasEntries={false}
        isRefreshing={refreshMutation.isPending}
        isMarkingRead={false}
        onRefresh={triggerRefresh}
        onMarkViewRead={noop}
        onAddFeed={() => {
          setDialogState({ kind: "create" });
        }}
      />
      <SummaryStatusAndFigures
        summary={summary}
        summaryData={summaryData}
        bannerError={bannerError}
      />
      <FeedsSection
        feeds={Loaded.map(Loaded.fromQuery(feedsQuery), (data) => data.feeds)}
        onRetry={() => {
          void feedsQuery.refetch();
        }}
        deletingId={
          deleteFeedMutation.isPending
            ? deleteFeedMutation.variables.id
            : undefined
        }
        onEditFeed={(feed) => {
          setDialogState({ kind: "edit", feed });
        }}
        onDeleteFeed={setConfirmDelete}
      />
      <UserFeedDialog
        state={dialogState}
        categories={
          feedsQuery.data?.categories ?? summaryData?.categories ?? []
        }
        onClose={() => {
          setDialogState({ kind: "closed" });
        }}
        onCreate={async (body) => {
          await createFeedMutation.mutateAsync(body);
        }}
        onUpdate={async (id, body) => {
          await updateFeedMutation.mutateAsync({ id, body });
        }}
      />
      <DeleteFeedDialog
        target={confirmDelete}
        isDeleting={deleteFeedMutation.isPending}
        onClose={() => {
          setConfirmDelete(undefined);
        }}
        onConfirm={() => {
          void confirmDeleteFeed();
        }}
      />
    </main>
  );
}

export function NotFoundPage(): React.JSX.Element {
  const summary = Loaded.fromQuery(useSummary());
  const summaryData = Loaded.getOrElse(summary, undefined);

  return (
    <main id="main" className="fd-workspace">
      <FeedsHeader
        title="Feeds"
        route={undefined}
        summary={summaryData}
        hasEntries={false}
        isRefreshing={false}
        isMarkingRead={false}
        onRefresh={noop}
        onMarkViewRead={noop}
        onAddFeed={noop}
      />
      <SummaryStatusAndFigures
        summary={summary}
        summaryData={summaryData}
        bannerError={undefined}
      />
      <State
        kind="empty"
        action={
          <Button render={<RouterLink href="/" />} nativeButton={false}>
            Return to Unread
          </Button>
        }
      >
        Page not found.
      </State>
    </main>
  );
}
