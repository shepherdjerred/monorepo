import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type HistoryPage = RouterOutputs["consumerPlayer"]["matchHistory"];
export type HistoryCursor = NonNullable<HistoryPage["nextCursor"]>;

/**
 * The games after the first page, read on demand: each page's `nextCursor`
 * asks for the one behind it. They belong to one feed (the filters, and where
 * the first page ends), so a different feed starts from none.
 */
export type OlderGames = {
  feed: string;
  pages: readonly HistoryPage[];
  status: "idle" | "loading" | "failed";
};

export type OlderGamesAction =
  | { type: "request"; feed: string }
  | { type: "loaded"; feed: string; page: HistoryPage }
  | { type: "failed"; feed: string };

export function noOlderGames(feed: string): OlderGames {
  return { feed, pages: [], status: "idle" };
}

export function olderGamesReducer(
  state: OlderGames,
  action: OlderGamesAction,
): OlderGames {
  if (action.type === "request") {
    return state.feed === action.feed
      ? { ...state, status: "loading" }
      : { ...noOlderGames(action.feed), status: "loading" };
  }
  // An answer for a feed the page has since left is not this feed's.
  if (action.feed !== state.feed) return state;
  return action.type === "loaded"
    ? { feed: state.feed, pages: [...state.pages, action.page], status: "idle" }
    : { ...state, status: "failed" };
}

/** What has been read for this feed: nothing, when the state is another's. */
export function olderGamesFor(state: OlderGames, feed: string): OlderGames {
  return state.feed === feed ? state : noOlderGames(feed);
}

/** The cursor for the page behind the last one read; none at the end. */
export function nextCursor(
  first: HistoryPage | undefined,
  older: OlderGames,
): HistoryCursor | undefined {
  return (older.pages.at(-1) ?? first)?.nextCursor ?? undefined;
}

/** The first page's games, then each later page's, newest first. */
export function allEntries(
  first: HistoryPage | undefined,
  older: OlderGames,
): HistoryPage["entries"] {
  return [
    ...(first?.entries ?? []),
    ...older.pages.flatMap((page) => page.entries),
  ];
}
