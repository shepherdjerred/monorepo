import { trpcErrorMessage } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type {
  IssueFilterTab,
  IssueListQuery,
  IssueSort,
} from "#shared/contract.ts";
import { IssuesInboxView } from "./issues-table.tsx";
import { useInvalidateTriage, useTRPC } from "./trpc.ts";

/** The inbox's URL state, as the route validated it. */
export type IssuesSearch = {
  readonly tab?: IssueFilterTab | undefined;
  readonly sort?: IssueSort | undefined;
  readonly q?: string | undefined;
  readonly release?: string | undefined;
  readonly project?: string | undefined;
};

/** A changed search key; `undefined` removes it from the URL. */
export type IssuesSearchChange = {
  readonly key: keyof IssuesSearch;
  readonly value: string | undefined;
};

export function IssuesPage({
  lockedSlug,
  search,
  onSearchChange,
}: {
  /** `/projects/$slug` pins the inbox to one project. */
  readonly lockedSlug?: string | undefined;
  readonly search: IssuesSearch;
  readonly onSearchChange: (change: IssuesSearchChange) => void;
}): React.JSX.Element {
  const trpc = useTRPC();
  const invalidateTriage = useInvalidateTriage();

  const tab = search.tab ?? "unresolved";
  const sort = search.sort ?? "last_seen";
  const query = search.q ?? "";
  const release = search.release ?? "";
  const projectFilter = lockedSlug ?? search.project ?? "";

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const updateParam = (
    key: IssuesSearchChange["key"],
    value: string,
    defaultValue = "",
  ): void => {
    setSelectedIds(new Set());
    onSearchChange({
      key,
      value: value === defaultValue || value.length === 0 ? undefined : value,
    });
  };

  const projectsQuery = useQuery(trpc.projects.list.queryOptions());

  const projectQuery = useQuery(
    trpc.projects.get.queryOptions(
      lockedSlug === undefined || lockedSlug.length === 0
        ? skipToken
        : { idOrSlug: lockedSlug },
    ),
  );

  const listParams: Omit<IssueListQuery, "cursor"> = useMemo(
    () => ({
      ...(projectFilter.length > 0 ? { project: projectFilter } : {}),
      tab,
      ...(query.trim().length > 0 ? { q: query.trim() } : {}),
      ...(release.trim().length > 0 ? { release: release.trim() } : {}),
      sort,
      order: "desc",
      limit: 50,
    }),
    [projectFilter, query, release, sort, tab],
  );

  const issuesQuery = useInfiniteQuery(
    trpc.issues.list.infiniteQueryOptions(listParams, {
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
  );

  const bulkMutation = useMutation(
    trpc.issues.bulkUpdate.mutationOptions({
      onSuccess: async () => {
        setSelectedIds(new Set());
        await invalidateTriage();
      },
    }),
  );

  const list = Loaded.fromQuery(issuesQuery);
  const pages = Loaded.getOrElse(list, undefined)?.pages;
  const items = useMemo(
    () => pages?.flatMap((page) => page.items) ?? [],
    [pages],
  );
  const visibleIdSet = useMemo(
    () => new Set(items.map((item) => item.id)),
    [items],
  );
  const activeSelectedIds = useMemo(() => {
    const filtered = new Set<string>();
    for (const id of selectedIds) {
      if (visibleIdSet.has(id)) {
        filtered.add(id);
      }
    }
    return filtered;
  }, [selectedIds, visibleIdSet]);

  const projects =
    Loaded.getOrElse(Loaded.fromQuery(projectsQuery), undefined)?.items ?? [];
  const projectSummary =
    Loaded.getOrElse(Loaded.fromQuery(projectQuery), undefined) ??
    (lockedSlug === undefined
      ? undefined
      : projects.find((item) => item.slug === lockedSlug));

  const title =
    lockedSlug === undefined ? "Issues" : (projectSummary?.name ?? lockedSlug);

  return (
    <PageRead
      state={list}
      title={title}
      loading="Loading issues…"
      retry={() => {
        void issuesQuery.refetch();
      }}
    >
      {() => (
        <IssuesInboxView
          title={title}
          tab={tab}
          query={query}
          sort={sort}
          projectFilter={projectFilter}
          lockedProjectSlug={lockedSlug}
          projectSummary={projectSummary}
          projects={projects}
          items={items}
          selectedIds={activeSelectedIds}
          hasNextPage={issuesQuery.hasNextPage}
          isFetchingNextPage={issuesQuery.isFetchingNextPage}
          isRefreshing={issuesQuery.isFetching}
          isMutating={bulkMutation.isPending}
          mutationError={
            bulkMutation.isError
              ? trpcErrorMessage(bulkMutation.error, "Unable to update issues")
              : null
          }
          onTabChange={(nextTab) => {
            updateParam("tab", nextTab, "unresolved");
          }}
          onQueryChange={(nextQuery) => {
            updateParam("q", nextQuery);
          }}
          onProjectFilterChange={(nextProject) => {
            updateParam("project", nextProject);
          }}
          onSortChange={(nextSort) => {
            updateParam("sort", nextSort, "last_seen");
          }}
          onSelectionChange={setSelectedIds}
          onBulkState={(state) => {
            bulkMutation.mutate({ ids: [...selectedIds], state });
          }}
          onLoadMore={() => {
            void issuesQuery.fetchNextPage();
          }}
          onRefresh={() => {
            void Promise.all([
              issuesQuery.refetch(),
              projectsQuery.refetch(),
              ...(lockedSlug === undefined ? [] : [projectQuery.refetch()]),
            ]);
          }}
        />
      )}
    </PageRead>
  );
}
