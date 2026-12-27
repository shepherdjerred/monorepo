import { trpcErrorMessage } from "@shepherdjerred/console-client";
import { toast } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryKey,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { z } from "zod";
import {
  IssueFilterTabSchema,
  type IssueFilterTab,
  type IssueListItem,
  type IssueListQuery,
  type IssueListResponse,
  type IssueSort,
  type IssueState,
} from "#shared/contract.ts";
import { issueTriage } from "./format.ts";
import { IssuesInboxView } from "./issues-table.tsx";
import { useInvalidateTriage, useTRPC } from "./trpc.ts";

const ListQueryKeyMetaSchema = z.object({
  input: z
    .object({
      tab: IssueFilterTabSchema.optional(),
    })
    .optional(),
});

function tabFromQueryKey(queryKey: QueryKey): IssueFilterTab {
  const parsed = ListQueryKeyMetaSchema.safeParse(queryKey[1]);
  return parsed.success
    ? (parsed.data.input?.tab ?? "unresolved")
    : "unresolved";
}

function applyOptimisticIssuesUpdate(
  data: InfiniteData<IssueListResponse> | undefined,
  targetIds: ReadonlySet<string>,
  nextState: IssueState,
  queryTab: IssueFilterTab,
): InfiniteData<IssueListResponse> | undefined {
  if (data === undefined) {
    return undefined;
  }
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.flatMap((item) => {
        if (!targetIds.has(item.id)) {
          return [item];
        }
        if (!issueTriage.matchesTab(nextState, item.regressedCount, queryTab)) {
          return [];
        }
        return [{ ...item, state: nextState }];
      }),
    })),
  };
}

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

function useOptimisticTriage(
  setSelectedIds: (ids: ReadonlySet<string>) => void,
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const invalidateTriage = useInvalidateTriage();
  const bulkMutation = useMutation(trpc.issues.bulkUpdate.mutationOptions());
  const undoMutation = useMutation(trpc.issues.bulkUpdate.mutationOptions());

  const triageIssues = (
    targets: readonly IssueListItem[],
    nextState: IssueState,
  ): void => {
    if (targets.length === 0) return;
    const targetIdSet = new Set(targets.map((item) => item.id));
    const snapshots = queryClient.getQueriesData<
      InfiniteData<IssueListResponse>
    >({ queryKey: trpc.issues.list.pathKey() });

    for (const [queryKey, data] of snapshots) {
      queryClient.setQueryData<InfiniteData<IssueListResponse>>(
        queryKey,
        applyOptimisticIssuesUpdate(
          data,
          targetIdSet,
          nextState,
          tabFromQueryKey(queryKey),
        ),
      );
    }

    const restore = (): void => {
      for (const [queryKey, data] of snapshots) {
        queryClient.setQueryData(queryKey, data);
      }
    };

    const previousByState = new Map<IssueState, string[]>();
    for (const item of targets) {
      const bucket = previousByState.get(item.state) ?? [];
      bucket.push(item.id);
      previousByState.set(item.state, bucket);
    }

    setSelectedIds(new Set());

    const runUndo = async (): Promise<void> => {
      const results = await Promise.allSettled(
        [...previousByState.entries()].map(([previousState, ids]) =>
          undoMutation.mutateAsync({ ids, state: previousState }),
        ),
      );
      const firstRejected = results.find(
        (result) => result.status === "rejected",
      );
      if (firstRejected?.status === "rejected") {
        toast.error(
          trpcErrorMessage(firstRejected.reason, "Unable to undo issue update"),
        );
      }
      await invalidateTriage();
    };

    const toastId = toast.undo(issueTriage.toastTitle(nextState, targets), {
      undo: () => {
        restore();
        void runUndo();
      },
    });

    bulkMutation.mutate(
      { ids: [...targetIdSet], state: nextState },
      {
        onSuccess: () => {
          void invalidateTriage();
        },
        onError: (error) => {
          restore();
          toast.dismiss(toastId);
          toast.error(trpcErrorMessage(error, "Unable to update issues"));
        },
      },
    );
  };

  return {
    triageIssues,
    isMutating: bulkMutation.isPending || undoMutation.isPending,
    mutationError: bulkMutation.isError
      ? trpcErrorMessage(bulkMutation.error, "Unable to update issues")
      : null,
  };
}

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
  const router = useRouter();

  const tab = search.tab ?? "unresolved";
  const sort = search.sort ?? "last_seen";
  const query = search.q ?? "";
  const release = search.release ?? "";
  const projectFilter = lockedSlug ?? search.project ?? "";

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const { triageIssues, isMutating, mutationError } =
    useOptimisticTriage(setSelectedIds);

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
      if (visibleIdSet.has(id)) filtered.add(id);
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
          isMutating={isMutating}
          mutationError={mutationError}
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
            const selectedItems = items.filter((item) =>
              activeSelectedIds.has(item.id),
            );
            triageIssues(selectedItems, state);
          }}
          onTriageIssues={triageIssues}
          onOpenIssue={(issue) => {
            void router.navigate({
              href: `/issues/${encodeURIComponent(issueTriage.ref(issue))}`,
            });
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
