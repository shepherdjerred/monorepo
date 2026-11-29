import { Loaded } from "@shepherdjerred/loaded";
import {
  keepPreviousData,
  skipToken,
  useQuery,
  type UseQueryOptions,
} from "@tanstack/react-query";
import type { Content } from "#src/model/content";
import { useContent } from "#src/hooks/use-content";
import { useBookmarks } from "#src/hooks/use-bookmarks";
import { useWatchStatus } from "#src/hooks/use-watch-status";
import { contentToSearchDocs } from "./search-doc.ts";
import { createSearchIndex } from "./index-builder.ts";
import type { SearchIndex } from "./index-builder.ts";
import { runSearch } from "./run-search.ts";
import type { SearchRunParams, SearchRunResult } from "./run-search.ts";

// Searches over the same catalog share the index, including while it builds.
const indexes = new WeakMap<Content, Promise<SearchIndex>>();

async function getSearchIndex(content: Content): Promise<SearchIndex> {
  let cached = indexes.get(content);
  if (cached === undefined) {
    cached = createSearchIndex(contentToSearchDocs(content));
    indexes.set(content, cached);
  }
  try {
    return await cached;
  } catch (error) {
    if (indexes.get(content) === cached) indexes.delete(content);
    throw error;
  }
}

function searchOptions(input: {
  content: Content | undefined;
  dataUpdatedAt: number;
  params: SearchRunParams;
  watchedUuids: ReadonlySet<string>;
  bookmarkedUuids: ReadonlySet<string>;
}): UseQueryOptions<SearchRunResult> {
  const { content, dataUpdatedAt, params, watchedUuids, bookmarkedUuids } =
    input;
  const execute =
    content === undefined
      ? skipToken
      : async () =>
          runSearch(await getSearchIndex(content), params, {
            watchedUuids,
            bookmarkedUuids,
          });
  return {
    // Use the catalog version instead of serializing every document in the key.
    queryKey: [
      "search",
      dataUpdatedAt,
      params,
      [...watchedUuids].sort().join(","),
      [...bookmarkedUuids].sort().join(","),
    ],
    placeholderData: keepPreviousData,
    // The search runs entirely in memory; never persist or refetch it.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60 * 1000,
    queryFn: execute,
  };
}

export function useSearch(params: SearchRunParams) {
  const { content: contentValue, dataUpdatedAt } = useContent();
  const { watchedUuids } = useWatchStatus();
  const { bookmarkedUuids } = useBookmarks();
  const query = useQuery(
    searchOptions({
      content: Loaded.getOrElse(contentValue, undefined),
      dataUpdatedAt,
      params,
      watchedUuids,
      bookmarkedUuids,
    }),
  );

  return {
    state: Loaded.fromQuery(query),
    refetch: query.refetch,
    isPlaceholderData: query.isPlaceholderData,
  };
}
