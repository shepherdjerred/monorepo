import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  keepPreviousData,
  skipToken,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { z } from "zod";
import { useTRPC, useTRPCClient } from "#client/data/api.ts";
import type { IssuePage } from "#client/data/cache.ts";
import { hiddenIssues } from "#client/data/mutations.ts";
import { IssueListSchema, type IssueListInput } from "#shared/schema.ts";
import { useCurrentActor } from "#client/data/identity.ts";
import type { RouteInfo } from "#client/shell/route.ts";
import { localToday } from "#client/due/dates.ts";
import { dueFilterInput } from "#client/due/due-filter.ts";
import {
  defaultSortDirection,
  hasSearchQuery,
  readDisplay,
} from "#client/views/display-options.ts";
import type { ListSearch } from "#client/routes/search.ts";
import {
  useGo,
  useHistoryKey,
  useListSearch,
  usePageLocation,
  useSearchWrite,
} from "#client/routes/navigation.tsx";

export const listPageSize = 100;
const boardPageSize = 250;

/**
 * A board column has no window to scroll pages into, and a drag needs every
 * neighbouring card, so the board reads the whole team as one cached page.
 */
async function everyIssue(
  client: ReturnType<typeof useTRPCClient>,
  input: IssueListInput,
) {
  const items: IssuePage["items"] = [];
  let cursor: string | undefined;
  do {
    const page = await client.issues.list.query({
      ...input,
      ...(cursor === undefined ? {} : { cursor }),
    });
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return { items, nextCursor: null, total: items.length };
}

/** The first page has no cursor; later ones carry the previous `nextCursor`. */
const firstCursor = (): string | undefined => undefined;

function visibleItems(
  pages: readonly IssuePage[],
  hidden: ReadonlySet<string>,
  includeArchived: boolean,
) {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.items)
    .filter((issue) => {
      if (
        seen.has(issue.id) ||
        hidden.has(issue.identifier) ||
        (!includeArchived && issue.archivedAt !== null)
      )
        return false;
      seen.add(issue.id);
      return true;
    });
}

/** Runs either the paged `issues.list` infinite query or the whole-board loader. */
function useIssuePagesQuery(input: IssueListInput | undefined, whole: boolean) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const paged = useInfiniteQuery(
    trpc.issues.list.infiniteQueryOptions(
      input === undefined || whole ? skipToken : input,
      {
        getNextPageParam: (last) => last.nextCursor ?? undefined,
        placeholderData: keepPreviousData,
      },
    ),
  );
  const board = useInfiniteQuery({
    queryKey: [
      ...(input === undefined
        ? trpc.issues.list.infiniteQueryKey()
        : trpc.issues.list.infiniteQueryKey(input)),
      "whole",
    ],
    queryFn:
      input === undefined || !whole
        ? skipToken
        : () => everyIssue(client, input),
    initialPageParam: firstCursor(),
    getNextPageParam: () => firstCursor(),
    placeholderData: keepPreviousData,
  });
  return whole ? board : paged;
}

/**
 * One `issues.list` query, a page at a time. Issues whose delete is waiting
 * to be undone are left out, as is an issue archived a moment ago in a list
 * that excludes archived ones.
 */
export function useIssuePages(
  input: IssueListInput | undefined,
  whole = input?.sort === "board",
) {
  const query = useIssuePagesQuery(input, whole);
  const hidden = useSyncExternalStore(hiddenIssues.subscribe, hiddenIssues.get);
  const pages = query.data?.pages;
  const includeArchived = input?.includeArchived === true;
  const items = useMemo(() => {
    // Rows can shift between pages while they load; show each issue once.
    return visibleItems(pages ?? [], hidden, includeArchived);
  }, [pages, hidden, includeArchived]);
  const moreFailed = query.isFetchNextPageError;
  return {
    items,
    /** Pages fetched so far; a restored list fetches this many again. */
    pageCount: pages?.length ?? 0,
    loading: query.isPending,
    /** Another filter's rows are standing in while this one loads. */
    placeholder: query.isPlaceholderData,
    /** Rows are shown and being revalidated or replaced. */
    busy:
      query.isPlaceholderData ||
      (query.isFetching && !query.isFetchingNextPage),
    error: moreFailed ? null : query.error,
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    moreError: moreFailed ? query.error : null,
    waitForItems: async () => {
      if (input === undefined)
        throw new Error("The issue list is not available");
      const result = await query.refetch({
        cancelRefetch: false,
        throwOnError: true,
      });
      if (result.data === undefined) throw new Error("Issue list is missing");
      return visibleItems(
        result.data.pages,
        hiddenIssues.get(),
        includeArchived,
      );
    },
    loadMore: () => {
      void query.fetchNextPage({ cancelRefetch: false });
    },
  };
}
export type IssuePages = ReturnType<typeof useIssuePages>;

/** The due date and sub-issue filters of a list address. */
function planningFilters(search: ListSearch) {
  return {
    ...(search.due === undefined
      ? {}
      : dueFilterInput(search.due, localToday(), search.state !== undefined)),
    ...(search.subissues === "hide" ? { hasParent: false } : {}),
  };
}

function sortParams(
  display: ReturnType<typeof readDisplay>,
  onBoard: boolean,
  search: ListSearch,
) {
  const activeSort = onBoard ? display.boardSort : display.sort;
  const activeDir = onBoard ? display.boardSortDir : display.sortDir;
  const explicitUpdatedInSearch =
    hasSearchQuery(search) &&
    activeSort === "updated" &&
    display.hasExplicitSort;
  return {
    sort: activeSort,
    dir:
      activeSort === "board"
        ? undefined
        : explicitUpdatedInSearch ||
            activeDir !== defaultSortDirection(activeSort)
          ? activeDir
          : undefined,
  };
}

function buildUrlListInput(
  route: RouteInfo,
  teamKey: string,
  search: ListSearch,
  actorKey: string,
): IssueListInput {
  const display = readDisplay(search);
  const onBoard = route.view === "board";
  return IssueListSchema.parse({
    teamKey,
    projectSlug: route.projectSlug ?? search.project,
    search: search.q,
    states: search.state ?? [],
    ...planningFilters(search),
    labels: search.label ?? [],
    kinds: search.kind ?? [],
    urgencies: search.urgency ?? [],
    impacts: search.impact ?? [],
    efforts: search.effort ?? [],
    assigneeKey: search.mine === "true" ? actorKey : search.assignee,
    creatorKey: search.creator,
    priority:
      search.priority === undefined ? undefined : Number(search.priority),
    includeArchived: search.archived === "true",
    ...sortParams(display, onBoard, search),
    limit: onBoard ? boardPageSize : listPageSize,
  });
}

type RememberedList = {
  readonly input: IssueListInput;
  readonly whole: boolean;
};

function createRememberedListStore() {
  let value: RememberedList | undefined;
  let key: string | undefined;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe: (
      listener: () => void,
      nextKey: string | undefined,
      next: RememberedList | undefined,
    ) => {
      listeners.add(listener);
      if (nextKey !== undefined && next !== undefined && key !== nextKey) {
        key = nextKey;
        value = next;
      }
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The issues behind the list, board and project views. An issue page keeps
 * the list it was reached from, so previous/next follow that list.
 */
export function useIssueList(route: RouteInfo, teamKey: string | undefined) {
  const search = useListSearch();
  const actor = useCurrentActor();
  const [store] = useState(createRememberedListStore);
  const fromUrl =
    teamKey !== undefined && route.isList
      ? buildUrlListInput(route, teamKey, search, actor.key)
      : undefined;
  const fromUrlWhole = route.view === "board" || fromUrl?.sort === "board";
  const fromUrlKey =
    fromUrl === undefined
      ? undefined
      : `${String(fromUrlWhole)}:${JSON.stringify(fromUrl)}`;
  const subscribe = useCallback(
    (listener: () => void) =>
      store.subscribe(
        listener,
        fromUrlKey,
        fromUrl === undefined
          ? undefined
          : { input: fromUrl, whole: fromUrlWhole },
      ),
    [store, fromUrl, fromUrlKey, fromUrlWhole],
  );
  const remembered = useSyncExternalStore(subscribe, store.getSnapshot);
  const fallback =
    teamKey !== undefined && route.view === "issue"
      ? (remembered ?? {
          input: IssueListSchema.parse({ teamKey, limit: listPageSize }),
          whole: false,
        })
      : undefined;
  const effective = fromUrl ?? fallback?.input;
  const whole =
    fromUrl === undefined
      ? (fallback?.whole ?? effective?.sort === "board")
      : fromUrlWhole;
  return useIssuePages(effective, whole);
}

const PeekStateSchema = z.object({ peek: z.literal("pushed") });

/**
 * The peeked issue lives in `?peek=`, so Back closes it and the URL can be
 * shared. Closing returns through history when this tab pushed the peek.
 */
export function usePeek(enabled: boolean) {
  const write = useSearchWrite();
  const go = useGo();
  const historyKey = useHistoryKey();
  const state: unknown = usePageLocation().state;
  const closing = useRef<string>(undefined);
  const peeked = useListSearch().peek;
  const identifier = enabled ? peeked : undefined;
  const pushed = PeekStateSchema.safeParse(state).success;
  if (identifier === undefined) {
    // Leaving the peek re-arms the guard, so Forward to the same entry can close again.
    closing.current = undefined;
  }
  function open(next: string) {
    write(
      { peek: next },
      {
        // Stepping between issues keeps one history entry for the peek.
        replace: identifier !== undefined,
        state: identifier === undefined ? { peek: "pushed" } : true,
      },
    );
  }
  function close() {
    if (identifier === undefined || closing.current === historyKey) {
      return;
    }
    closing.current = historyKey;
    if (pushed) {
      go(-1);
      return;
    }
    write({ peek: undefined }, { replace: true });
  }
  return { identifier, open, close };
}
