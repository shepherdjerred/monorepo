import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CatalogSearchSchema, type CatalogSearch } from "#shared/api.ts";
import type { LibraryAccess } from "#shared/catalog/contract.ts";
import { ApiError, readApi, STALE_TIME } from "#client/api.ts";
import { useUser } from "#client/shell/user.ts";
import type { CursorPage } from "#client/ui/use-cursor-list.ts";
import { uniqueEntries, type CatalogEntry } from "./card.ts";
import { catalogReadPath, type CatalogSource } from "./view.ts";

/** Every catalog read is under this key, so one call refreshes them all. */
export const CATALOG_QUERY_KEY = "catalog";

/**
 * One answer of the catalog as a page of the list. `access` is the page's
 * own: it holds whether or not the page has a title to carry it.
 */
type CatalogPage = CursorPage<CatalogEntry> & { access: LibraryAccess };

/**
 * The catalog numbers its pages, so the cursor the list follows is the next
 * page's number. Each title also keeps the `libraryAccess` of the page it
 * came on, which is what its card is drawn from.
 */
export function catalogPage(answer: CatalogSearch): CatalogPage {
  return {
    items: answer.results.map((item) => ({
      item,
      access: answer.libraryAccess,
    })),
    nextCursor:
      answer.page < answer.totalPages ? String(answer.page + 1) : null,
    access: answer.libraryAccess,
  };
}

/**
 * Whether any page read so far could not be checked against the library.
 * Access is confirmed for a few minutes at a time, so a later page can come
 * back unable to say what an earlier one could; and a page that found no
 * titles could still not be checked.
 */
export function accessIsStale(
  pages: readonly Pick<CatalogPage, "access">[],
): boolean {
  return pages.some((page) => page.access === "stale");
}

async function readCatalogPage(
  source: CatalogSource,
  cursor: string | null,
): Promise<QueryOutcome<CatalogPage>> {
  try {
    const answer = await readApi(
      catalogReadPath(source, cursor === null ? 1 : Number(cursor)),
      CatalogSearchSchema,
    );
    return { kind: "data", value: catalogPage(answer) };
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 401 || error.status === 403)
    ) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
}

type CatalogResults = {
  entries: ReturnType<typeof uniqueEntries>;
  accessStale: boolean;
};

// A refusal on any page hides the whole list until another read succeeds.
// The query caches the refusal so a later transport error cannot revive rows.
function catalogOutcome({
  pages,
}: {
  pages: readonly QueryOutcome<CatalogPage>[];
}): QueryOutcome<CatalogResults> {
  const available: CatalogPage[] = [];
  for (const page of pages) {
    if (page.kind === "unavailable") return page;
    available.push(page.value);
  }
  return {
    kind: "data",
    value: {
      entries: uniqueEntries(available.flatMap((page) => page.items)),
      accessStale: accessIsStale(available),
    },
  };
}

/** A search or a feed, a page at a time, shared between surfaces for this viewer. */
export function useCatalogList(source: CatalogSource) {
  const user = useUser();
  const query = useInfiniteQuery({
    queryKey: [CATALOG_QUERY_KEY, user.id, source],
    queryFn: ({ pageParam }: { pageParam: string | null }) =>
      readCatalogPage(source, pageParam),
    staleTime: source.kind === "feed" ? STALE_TIME.discover : STALE_TIME.search,
    initialPageParam: null,
    getNextPageParam: (last) =>
      last.kind === "data" ? (last.value.nextCursor ?? undefined) : undefined,
    placeholderData: (previous) =>
      previous?.pages.every((page) => page.kind === "data") === true
        ? previous
        : undefined,
    select: catalogOutcome,
  });
  const loaded = Loaded.fromQueryOutcome(query);
  const data = Loaded.getOrElse(loaded, undefined);
  const hasMore = !query.isPlaceholderData && query.hasNextPage;
  const { flatMap } = Loaded;
  const state = query.isPlaceholderData
    ? flatMap(loaded, (current) =>
        current.entries.length === 0 ? Loaded.idle() : Loaded.done(current),
      )
    : loaded;
  return {
    state,
    accessStale: data?.accessStale ?? false,
    placeholder: query.isPlaceholderData,
    hasMore,
    loadingMore: query.isFetchingNextPage,
    nextPageFailed: query.isFetchNextPageError,
    loadMore: () => {
      if (hasMore && !query.isFetching)
        void query.fetchNextPage({ cancelRefetch: false });
    },
    retry: () => {
      void query.refetch({ cancelRefetch: false });
    },
  };
}

export type CatalogList = ReturnType<typeof useCatalogList>;
