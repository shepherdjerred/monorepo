import type { PersonRef } from "@scout-for-lol/data";
import { useQueryClient } from "@tanstack/react-query";
import { useReducer } from "react";
import {
  allEntries,
  nextCursor,
  noOlderGames,
  olderGamesFor,
  olderGamesReducer,
  type HistoryCursor,
  type HistoryPage,
} from "#src/lib/player/older-games.ts";
import {
  olderGamesInput,
  type HistoryEntry,
} from "#src/lib/player/player-feed.ts";
import type { PlayerProfileFilters } from "#src/lib/player/player-profile-filters.ts";
import { PROTECTED_QUERY_OPTIONS } from "#src/lib/query/protected-query-options.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

export type MoreGames = {
  status: "idle" | "loading" | "failed";
  onShowMore: () => void;
};

/**
 * The first page's games and everything behind them. The first page is the
 * route's own query (and its loader's preload); later pages are read only when
 * asked for, and `more` is absent once the last one is in.
 */
export function useOlderGames(
  playerId: PersonRef,
  filters: PlayerProfileFilters,
  first: HistoryPage | undefined,
): { entries: readonly HistoryEntry[]; more: MoreGames | undefined } {
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const feed = JSON.stringify([filters, first?.nextCursor ?? null]);
  const [state, dispatch] = useReducer(olderGamesReducer, feed, noOlderGames);
  const older = olderGamesFor(state, feed);
  const cursor = nextCursor(first, older);
  const entries = allEntries(first, older);
  if (cursor === undefined) return { entries, more: undefined };

  // The viewer's access is rechecked on every page: nothing is retained.
  const readPage = async (behind: HistoryCursor): Promise<void> => {
    try {
      const page = await queryClient.query(
        trpc.consumerPlayer.matchHistory.queryOptions(
          olderGamesInput(playerId, filters, behind),
          PROTECTED_QUERY_OPTIONS,
        ),
      );
      dispatch({ type: "loaded", feed, page });
    } catch {
      dispatch({ type: "failed", feed });
    }
  };
  return {
    entries,
    more: {
      status: older.status,
      onShowMore: () => {
        if (older.status === "loading") return;
        dispatch({ type: "request", feed });
        void readPage(cursor);
      },
    },
  };
}
