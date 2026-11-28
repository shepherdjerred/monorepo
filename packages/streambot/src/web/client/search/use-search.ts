import { useEffect, useMemo, useState } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { useQueries } from "@tanstack/react-query";
import {
  SearchResponseSchema,
  type SearchKind,
  type SearchResponse,
} from "@shepherdjerred/streambot/web/shared/search-contracts.ts";
import type { WebRoom } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import {
  apiRequest,
  apiUrl,
  type ApiFailure,
  type ApiResult,
} from "@shepherdjerred/streambot/web/client/api.ts";
import {
  rowItem,
  type MediaItem,
} from "@shepherdjerred/streambot/web/client/media/row-model.ts";
import { RequestFailure } from "@shepherdjerred/streambot/web/client/use-load.ts";

type Capabilities = WebRoom["capabilities"];

export type GroupKey =
  "library" | "songs" | "albums" | "videos" | "live" | "history";

type GroupSpec = {
  readonly key: GroupKey;
  readonly title: string;
  readonly kinds: readonly SearchKind[];
  readonly enabled: (capabilities: Capabilities) => boolean;
};

/** Result groups in display order; each loads on its own. */
export const GROUPS: readonly GroupSpec[] = [
  {
    key: "library",
    title: "Your library",
    kinds: ["library"],
    enabled: () => true,
  },
  {
    key: "songs",
    title: "Songs",
    kinds: ["songs"],
    enabled: (capabilities) => capabilities.musicCatalog,
  },
  {
    key: "albums",
    title: "Albums & artists",
    kinds: ["albums", "artists"],
    enabled: (capabilities) => capabilities.musicCatalog,
  },
  { key: "videos", title: "Videos", kinds: ["videos"], enabled: () => true },
  {
    key: "live",
    title: "Live games",
    kinds: ["live"],
    enabled: (capabilities) => capabilities.sports,
  },
  {
    key: "history",
    title: "From your history",
    kinds: ["history"],
    enabled: (capabilities) => capabilities.history,
  },
];

export type GroupState =
  | { readonly status: "loading"; readonly items: readonly MediaItem[] }
  | {
      readonly status: "done";
      readonly items: readonly MediaItem[];
      readonly correctedQuery?: string;
    }
  | { readonly status: "failed"; readonly failure: ApiFailure };

/** A pasted http(s) link is one row in its own group; nothing else is searched for it. */
export function isLinkQuery(query: string): boolean {
  return /^https?:\/\/\S+$/iu.test(query.trim());
}

/** The groups a query searches, given what this viewer may use. */
export function searchedGroups(
  query: string,
  capabilities: Capabilities,
): readonly GroupSpec[] {
  if (isLinkQuery(query))
    return GROUPS.filter((group) => group.key === "videos").map((group) => ({
      ...group,
      title: "Link",
    }));
  return GROUPS.filter((group) => group.enabled(capabilities));
}

const DEBOUNCE_MS = 250;

/**
 * Searches every enabled group for `query` once typing pauses. Each group is its own request and
 * renders as soon as it answers; a newer query aborts every request of the older one. A group that
 * is loading again keeps its previous rows so the list does not flash.
 */
export function useSearch(
  query: string,
  guildId: string,
  capabilities: Capabilities | null,
) {
  const [settled, setSettled] = useState("");
  const trimmed = query.trim();
  const flags =
    capabilities === null
      ? ""
      : [
          capabilities.musicCatalog,
          capabilities.sports,
          capabilities.history,
        ].join(",");
  const previous = useMemo(
    () => new Map<GroupKey, readonly MediaItem[]>(),
    [guildId, flags],
  );

  useEffect(() => {
    if (trimmed === "" || guildId === "" || flags === "") return;
    const timer = setTimeout(() => {
      setSettled(trimmed);
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [trimmed, guildId, flags]);

  const specs =
    capabilities === null || settled === ""
      ? []
      : searchedGroups(settled, capabilities);
  const queries = useQueries({
    queries: specs.map((group) => ({
      queryKey: [
        "streambot-search",
        guildId,
        flags,
        settled,
        trimmed,
        group.key,
      ],
      enabled: guildId !== "" && trimmed === settled,
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const results = await Promise.all(
          group.kinds.map((kind) =>
            apiRequest(
              apiUrl("/api/search/v2", { guildId, kind, q: settled }),
              SearchResponseSchema,
              { signal },
            ),
          ),
        );
        const state = groupState(results);
        if (state.status === "failed") throw new RequestFailure(state.failure);
        if (state.status !== "done")
          throw new Error("Search returned an incomplete group");
        return state;
      },
    })),
  });
  useEffect(() => {
    for (const [index, spec] of specs.entries()) {
      const data = queries[index]?.data;
      if (data !== undefined) previous.set(spec.key, data.items);
      if (queries[index]?.isError === true) previous.delete(spec.key);
    }
  });
  const groups: Partial<Record<GroupKey, GroupState>> = {};
  for (const [index, spec] of specs.entries()) {
    const queryResult = queries[index];
    if (queryResult === undefined) continue;
    const loaded = Loaded.strict(Loaded.fromQuery(queryResult));
    groups[spec.key] = queryResult.isFetching
      ? { status: "loading", items: previous.get(spec.key) ?? [] }
      : Loaded.match<Extract<GroupState, { status: "done" }>, GroupState>(
          loaded,
          {
            loading: () => ({
              status: "loading",
              items: previous.get(spec.key) ?? [],
            }),
            error: (errors) => {
              const error = errors[0].error;
              if (!(error instanceof RequestFailure)) throw error;
              return { status: "failed", failure: error.failure };
            },
            available: (data) => data,
          },
        );
  }

  return {
    /** The query the shown groups belong to. */
    settled,
    groups,
    specs,
    retry: (key: GroupKey) => {
      const index = specs.findIndex((group) => group.key === key);
      if (index !== -1) void queries[index]?.refetch();
    },
  };
}

/**
 * One group's state from its requests (albums and artists are two): the first failure, or every
 * row in request order with the provider's typo correction when it made one.
 */
export function groupState(
  results: readonly ApiResult<SearchResponse>[],
): GroupState {
  const items: MediaItem[] = [];
  let correctedQuery: string | undefined;
  for (const result of results) {
    if (!result.ok) return { status: "failed", failure: result.failure };
    items.push(...result.data.items.map((row) => rowItem(row)));
    correctedQuery ??= result.data.correctedQuery;
  }
  return correctedQuery === undefined
    ? { status: "done", items }
    : { status: "done", items, correctedQuery };
}
